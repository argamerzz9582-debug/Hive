import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, markVerified, closeCtx, type TestCtx } from './helpers.js';
import { TierARouter } from '../src/providers/router.js';
import { createAgent, getAgent } from '../src/agents.js';
import { createTask, getTask } from '../src/tasks.js';
import { runAgentTurn } from '../src/runtime.js';
import type { ProviderRow, NormalizedChat } from '../src/providers/types.js';

// PART 12 C/D — real agent runtime over the Tier-A router (mocked upstream).

function runtimeFor(ctx: TestCtx, fetchChat: (p: ProviderRow) => Promise<NormalizedChat>) {
  const router = new TierARouter({ db: ctx.db, cfg: ctx.cfg, fetchChat });
  return {
    router,
    deps: {
      db: ctx.db,
      cfg: ctx.cfg,
      router,
      hub: ctx.hub,
      registry: ctx.registry,
      root: ctx.root,
    },
  };
}

test('agent completes a task through the router (real request path)', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    const agent = createAgent(ctx.db, { name: 'Wynne', role: 'Analyst' });
    const task = createTask(ctx.db, { title: 'Summarize the quarter', assignedTo: agent.id });
    let calls = 0;
    const { deps } = runtimeFor(ctx, async () => {
      calls += 1;
      return { content: 'FINAL: Q3 was steady.', model: 'm' };
    });
    const out = await runAgentTurn(deps, agent.id, { taskId: task.id });
    assert.equal(out.status, 'completed');
    assert.ok(calls >= 1);
    const after = getTask(ctx.db, task.id);
    assert.equal(after.status, 'done');
    assert.match(after.result ?? '', /Q3 was steady/);
    const agentAfter = getAgent(ctx.db, agent.id);
    assert.equal(agentAfter.status, 'idle');
    // Lifecycle persisted
    const runs = ctx.db
      .prepare('SELECT to_status FROM agent_runs WHERE agent_id = ? ORDER BY id')
      .all(agent.id) as Array<{ to_status: string }>;
    assert.ok(runs.some((r) => r.to_status === 'working'));
    assert.ok(runs.some((r) => r.to_status === 'completed'));
  } finally {
    closeCtx(ctx);
  }
});

test('stopped agent never reaches the provider', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    const agent = createAgent(ctx.db, { name: 'Stopped', role: 'Analyst' });
    const task = createTask(ctx.db, { title: 'should not run', assignedTo: agent.id });
    // Force stopped state directly (legal transition path: user stop).
    ctx.db.prepare("UPDATE agents SET status = 'stopped' WHERE id = ?").run(agent.id);
    let calls = 0;
    const { deps } = runtimeFor(ctx, async () => {
      calls += 1;
      return { content: 'FINAL: nope', model: 'm' };
    });
    const out = await runAgentTurn(deps, agent.id, { taskId: task.id });
    assert.equal(out.status, 'cancelled');
    assert.equal(calls, 0);
    assert.equal(getTask(ctx.db, task.id).status, 'todo'); // untouched
  } finally {
    closeCtx(ctx);
  }
});

test('no verified provider → task blocked, agent failed (honest failure)', async () => {
  const ctx = makeCtx();
  try {
    const agent = createAgent(ctx.db, { name: 'Waiting', role: 'Analyst' });
    const task = createTask(ctx.db, { title: 'needs ai', assignedTo: agent.id });
    const { deps } = runtimeFor(ctx, async () => ({ content: 'x', model: 'm' }));
    const out = await runAgentTurn(deps, agent.id, { taskId: task.id });
    assert.equal(out.status, 'failed');
    assert.match(out.reason, /No verified Tier-A provider/);
    assert.equal(getTask(ctx.db, task.id).status, 'blocked');
    assert.equal(getAgent(ctx.db, agent.id).status, 'failed');
  } finally {
    closeCtx(ctx);
  }
});

test('tool call loop: file write with lease, then finalize', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    const agent = createAgent(ctx.db, {
      name: 'Writer',
      role: 'Engineer',
      capabilities: ['task', 'file.read', 'file.write', 'memory'],
    });
    const task = createTask(ctx.db, { title: 'Write notes.md', assignedTo: agent.id });
    const script = [
      { content: 'TOOL: {"name":"file.write","args":{"path":"notes.md","content":"hello from agent"}}', model: 'm' },
      { content: 'FINAL: wrote notes.md', model: 'm' },
    ];
    let i = 0;
    const { deps } = runtimeFor(ctx, async () => script[Math.min(i++, script.length - 1)]);
    const out = await runAgentTurn(deps, agent.id, { taskId: task.id });
    assert.equal(out.status, 'completed');
    const written = await import('node:fs').then((fs) =>
      fs.readFileSync(`${ctx.root}/notes.md`, 'utf8')
    );
    assert.match(written, /hello from agent/);
    // file change logged with agent provenance
    const change = ctx.db
      .prepare("SELECT agent_id FROM file_changes WHERE path = 'notes.md'")
      .get() as { agent_id: string } | undefined;
    assert.equal(change?.agent_id, agent.id);
  } finally {
    closeCtx(ctx);
  }
});
