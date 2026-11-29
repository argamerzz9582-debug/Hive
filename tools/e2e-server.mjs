#!/usr/bin/env node
/**
 * E2E smoke against a REAL HIVE server process (no mocks).
 * Boots `server/src/index.ts`, exercises the API surface the app uses,
 * opens a WebSocket, and asserts cursor replay + live events.
 * Exit 0 = all checks pass. Used by the implementation report.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';

const PORT = 8791;
const TOKEN = 'e2e-smoke-token';
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
};

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  return { status: res.status, data };
}

const server = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'server/src/index.ts'],
  {
    env: {
      ...process.env,
      PORT: String(PORT),
      HIVE_TOKEN: TOKEN,
      HIVE_DATA_DIR: '/tmp/hive-e2e-data',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }
);
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

const cleanup = () => {
  try {
    server.kill('SIGTERM');
  } catch {
    /* already dead */
  }
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

try {
  // 1. Wait for boot + status
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE}/api/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      /* not yet */
    }
    await sleep(250);
  }
  ok('server boots + /api/status 200', up, serverLog.slice(-500));

  const status = (await req('GET', '/api/status')).data;
  ok('status shape (version/serverTime)', !!status?.version && !!status?.serverTime);

  // 2. Auth: bad token rejected timing-safe
  const bad = await fetch(`${BASE}/api/status`, { headers: { authorization: 'Bearer nope' } });
  ok('bad token → 401', bad.status === 401, `got ${bad.status}`);

  // 3. Providers: seeds exist, all NEEDS_REVIEW (honest offline sandbox)
  const prov = (await req('GET', '/api/providers')).data;
  ok('providers seeded', Array.isArray(prov?.providers) && prov.providers.length >= 5);
  const anyVerified = prov.providers.some((p) => p.eligibility === 'VERIFIED_TIER_A');
  ok('no fabricated VERIFIED states', anyVerified === false);

  // 4. Router chat with tampered model → explicit error (no silent fallback)
  const chat = await req('POST', '/api/chat/completions', {
    messages: [{ role: 'user', content: 'hi' }],
    model: 'gpt-4o',
  });
  ok('chat tampered model → 503 INELIGIBLE_MODEL', chat.status === 503 && chat.data?.error?.code === 'INELIGIBLE_MODEL', JSON.stringify(chat.data));
  const chatAuto = await req('POST', '/api/chat/completions', {
    messages: [{ role: 'user', content: 'hi' }],
  });
  ok(
    'chat auto → explicit NO_TIER_A_PROVIDER (empty pool is honest)',
    chatAuto.status === 503 && chatAuto.data?.error?.code === 'NO_TIER_A_PROVIDER',
    JSON.stringify(chatAuto.data)
  );

  // 5. Agent lifecycle
  const hire = await req('POST', '/api/agents', { name: 'Dwight', role: 'Regional Assistant' });
  ok('hire agent', hire.status === 200 && hire.data?.agent?.id?.startsWith('agent_'));
  const agentId = hire.data?.agent?.id;

  // 6. Task lifecycle: create → assign → review → done
  const task = await req('POST', '/api/tasks', { title: 'E2E task', assignedTo: agentId });
  ok('create task', task.status === 200 && task.data?.task?.id?.startsWith('task_'));
  const taskId = task.data?.task?.id;
  let t = (await req('GET', '/api/tasks')).data.tasks.find((x) => x.id === taskId);
  const r1 = await req('PATCH', `/api/tasks/${taskId}`, { status: 'doing', expectedVersion: t.version });
  ok('assign/start → doing', r1.status === 200 && r1.data?.task?.status === 'doing', JSON.stringify(r1.data));
  t = r1.data.task;
  const r2 = await req('PATCH', `/api/tasks/${taskId}`, { status: 'review', expectedVersion: t.version });
  ok('→ review (needs approval)', r2.status === 200 && r2.data?.task?.status === 'review');
  const r3 = await req('PATCH', `/api/tasks/${taskId}`, { status: 'done', expectedVersion: r2.data.task.version });
  ok(
    'done before approval → 409 APPROVAL_REQUIRED',
    r3.status === 409 && r3.data?.error?.code === 'APPROVAL_REQUIRED',
    `got ${r3.status} ${JSON.stringify(r3.data)}`
  );
  const ap = await req('POST', `/api/tasks/${taskId}/approve`, {});
  ok(
    'approve → done',
    ap.status === 200 && ap.data?.approved === true && ap.data?.task?.status === 'done',
    JSON.stringify(ap.data)
  );

  // 7. Run outcome: honest failure (empty pool) — no fabricated completion
  const run = await req('POST', `/api/agents/${agentId}/run`, { message: 'do the thing' });
  ok(
    'run → honest failure (NO_TIER_A_PROVIDER)',
    run.status === 200 && run.data?.outcome?.status === 'failed' && run.data?.outcome?.reason.includes('No verified Tier-A'),
    JSON.stringify(run.data)
  );

  // 8. Michael goal → bounded plan OR explicit honest unavailability (no fabrication)
  const goal = await req('POST', '/api/michael/goal', { goal: 'Ship the office newsletter' });
  const goalOk =
    (goal.status === 200 && Array.isArray(goal.data?.tasks)) ||
    (goal.data?.error?.code === 'PLANNING_UNAVAILABLE' &&
      String(goal.data?.error?.message).includes('No verified Tier-A'));
  ok('michael goal → plan or honest PLANNING_UNAVAILABLE', goalOk, JSON.stringify(goal.data).slice(0, 200));

  // 9. Memory
  const mem = await req('POST', '/api/memory', { title: 'e2e', body: 'note', tags: ['x'] });
  ok('memory add', mem.status === 200);
  const mems = (await req('GET', '/api/memory?q=e2e')).data;
  ok('memory search', mems?.entries?.some((e) => e.title === 'e2e'));

  // 10. Workspace: traversal defused
  const trav = await fetch(`${BASE}/api/files/content?agentId=${agentId}&path=..%2F..%2Fsecret.txt`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  ok('traversal read → 400', trav.status === 400, `got ${trav.status}`);

  // 11. Shell tool disabled by default via run… (registry gate covered in unit tests)

  // 12. WebSocket: hello + live agent.created event + cursor replay
  const eventsBefore = (await req('GET', '/api/events?cursor=0&limit=200')).data;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(TOKEN)}&cursor=0`);
  const frames = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws timeout')), 5000);
    let sawHello = false;
    ws.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      frames.push(f);
      if (f.type === 'hello') sawHello = true;
      if (sawHello && f.type === 'event' && f.eventType === 'agent.created') {
        // allow the rest of the live batch to arrive before asserting
        setTimeout(() => {
          clearTimeout(timer);
          resolve();
        }, 200);
      }
    });
    ws.on('error', reject);
    ws.on('open', () => {
      void req('POST', '/api/agents', { name: 'Pam', role: 'Reception' }).catch(() => undefined);
    });
  });
  ok('ws hello frame first', frames[0]?.type === 'hello', JSON.stringify(frames[0]));
  ok('ws live agent.created event', frames.some((f) => f.eventType === 'agent.created'));
  const eventFrames = frames.filter((f) => f.type === 'event');
  ok(
    'ws replay gap covered (backlog before live event)',
    eventFrames.length >= eventsBefore.events.length,
    `${eventFrames.length} vs ${eventsBefore.events.length}`
  );
  ws.close();

  // 13. Cursor replay from mid-history
  const mid = Math.floor((eventsBefore.cursor ?? 1) / 2);
  const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(TOKEN)}&cursor=${mid}`);
  const replayed = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws2 timeout')), 5000);
    ws2.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      if (f.type === 'event') replayed.push(f);
      if (f.type === 'hello') {
        // hello first; wait a beat for replay batch
        setTimeout(resolve, 300);
      }
    });
    ws2.on('error', reject);
  });
  ok(
    'cursor replay from midpoint (ids strictly increasing, no dupes)',
    replayed.length > 0 &&
      replayed.every((f, i) => i === 0 || f.id > replayed[i - 1].id) &&
      replayed.every((f) => f.id > mid),
    `count=${replayed.length} mid=${mid}`
  );
  ws2.close();

  console.log(failures === 0 ? '\nE2E: ALL CHECKS PASSED' : `\nE2E: ${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
} catch (err) {
  console.error('E2E error:', err);
  console.error('server log tail:', serverLog.slice(-1000));
  process.exitCode = 1;
} finally {
  cleanup();
}
