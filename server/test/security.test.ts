import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, closeCtx } from './helpers.js';
import { resolveSafe, readWorkspaceFile, writeWorkspaceFile, WorkspaceError } from '../src/workspace.js';
import { assertApprovedUpstream, SsrfError, guardedFetch } from '../src/providers/ssrf.js';
import { buildRegistry } from '../src/tools/impl.js';

// PART 12 D — tool/security (29..39 core)

test('32: path traversal and absolute paths rejected', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () => resolveSafe(ctx.root, '../../etc/passwd'),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'TRAVERSAL'
    );
    assert.throws(
      () => resolveSafe(ctx.root, '/etc/passwd'),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'BAD_PATH'
    );
    assert.throws(
      () => resolveSafe(ctx.root, 'a/../../b'),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'TRAVERSAL'
    );
    // Valid path resolves inside the root.
    const ok = resolveSafe(ctx.root, 'notes/ok.md');
    assert.ok(ok.startsWith(path.resolve(ctx.root)));
  } finally {
    closeCtx(ctx);
  }
});

test('32b: symlink escape rejected', () => {
  const ctx = makeCtx();
  try {
    const outside = path.join(ctx.dir, 'outside.txt');
    fs.writeFileSync(outside, 'secret');
    fs.symlinkSync(outside, path.join(ctx.root, 'link.txt'));
    assert.throws(
      () => readWorkspaceFile(ctx.root, 'link.txt'),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'TRAVERSAL'
    );
  } finally {
    closeCtx(ctx);
  }
});

test('35: SSRF — non-allowlisted hosts and private addresses rejected', async () => {
  const ctx = makeCtx();
  try {
    await assert.rejects(
      () => assertApprovedUpstream('https://evil.example.com/v1/chat', ctx.cfg),
      SsrfError
    );
    await assert.rejects(
      () => assertApprovedUpstream('https://169.254.169.254/latest/meta-data', ctx.cfg),
      SsrfError
    );
    await assert.rejects(
      () => assertApprovedUpstream('http://text.pollinations.ai/x', ctx.cfg), // http blocked
      SsrfError
    );
    // Allowlisted https host passes the guard.
    const u = await assertApprovedUpstream('https://text.pollinations.ai/v1/models', ctx.cfg);
    assert.equal(u.hostname, 'text.pollinations.ai');
  } finally {
    closeCtx(ctx);
  }
});

test('36: redirect to an unapproved host rejected by guardedFetch', async () => {
  const ctx = makeCtx({ HIVE_ALLOW_LOCAL_UPSTREAM: '1' });
  try {
    // Local "upstream" is only allowed when it is also on the allowlist.
    ctx.cfg.approvedHosts.add('127.0.0.1');
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: 'http://evil.internal/steal' });
        res.end();
      } else {
        res.writeHead(200);
        res.end('ok');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      await assert.rejects(
        () => guardedFetch(`http://127.0.0.1:${port}/start`, {}, ctx.cfg),
        SsrfError
      );
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    closeCtx(ctx);
  }
});

test('29+30: invalid tool args rejected; capability allowlist enforced', async () => {
  const ctx = makeCtx();
  try {
    const registry = buildRegistry();
    const toolCtx = {
      db: ctx.db,
      cfg: ctx.cfg,
      root: ctx.root,
      agentId: 'agent_nocaps',
      approved: new Set<string>(),
      emit: () => {},
    };
    ctx.db
      .prepare(
        `INSERT INTO agents(id, name, role, capabilities, created_at, updated_at)
         VALUES ('agent_nocaps','N','Analyst','["task"]',?,?)`
      )
      .run(new Date().toISOString(), new Date().toISOString());

    // Invalid args
    const bad = await registry.execute('task.create', { title: 123 }, toolCtx);
    assert.ok(!bad.ok && 'code' in bad && bad.code === 'INVALID_ARGS');

    // file.read not in capabilities → denied
    const denied = await registry.execute('file.read', { path: 'x.md' }, toolCtx);
    assert.ok(!denied.ok && 'code' in denied && denied.code === 'CAPABILITY_DENIED');
  } finally {
    closeCtx(ctx);
  }
});

test('33: shell tool is disabled by default and cwd traversal rejected', async () => {
  const ctx = makeCtx();
  try {
    const registry = buildRegistry();
    const base = {
      db: ctx.db,
      cfg: ctx.cfg,
      root: ctx.root,
      agentId: 'shell_agent',
      approved: new Set<string>(),
      emit: () => {},
    };
    ctx.db
      .prepare(
        `INSERT INTO agents(id, name, role, capabilities, created_at, updated_at)
         VALUES ('shell_agent','S','Engineer','["shell"]',?,?)`
      )
      .run(new Date().toISOString(), new Date().toISOString());

    // Disabled → error even with approval
    const off = await registry.execute('shell', { command: ['echo', 'hi'] }, base);
    assert.ok(!off.ok && 'code' in off && off.code === 'TOOL_ERROR');
    if (!off.ok && 'error' in off) assert.match(off.error, /disabled/);

    // Enabled + approved → cwd traversal still rejected before any exec
    const enabled = {
      ...base,
      cfg: { ...ctx.cfg, enableShell: true },
      taskId: 't_shell',
      approved: new Set(['t_shell']),
    };
    const escape = await registry.execute(
      'shell',
      { command: ['echo', 'pwn'], cwd: '../../etc' },
      enabled
    );
    assert.ok(!escape.ok && 'code' in escape && escape.code === 'TOOL_ERROR');
    if (!escape.ok && 'error' in escape) assert.match(escape.error, /workspace/);

    // Destructive tool without approval → approval gate
    ctx.db
      .prepare(
        `INSERT INTO agents(id, name, role, capabilities, created_at, updated_at)
         VALUES ('git_agent','G','Engineer','["git"]',?,?)`
      )
      .run(new Date().toISOString(), new Date().toISOString());
    const gitCtx = { ...base, agentId: 'git_agent' };
    const needsApproval = await registry.execute('git.commit', { message: 'x' }, gitCtx);
    assert.ok('approvalRequired' in needsApproval);
  } finally {
    closeCtx(ctx);
  }
});

test('37: oversized file writes rejected (1MB cap)', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () => writeWorkspaceFile(ctx.root, 'big.md', 'x'.repeat(1024 * 1024 + 1)),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'TOO_LARGE'
    );
  } finally {
    closeCtx(ctx);
  }
});
