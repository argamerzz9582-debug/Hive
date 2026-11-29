import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeCtx, closeCtx } from './helpers.js';
import {
  createWebhook,
  handleWebhook,
  verifySignature,
  rateLimit,
} from '../src/webhooks.js';

// PART 12 E — webhook signature/replay/idempotency (47)

function sign(secret: string, ts: number, body: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
}

test('valid signature accepted → task created; replayed delivery is idempotent', () => {
  const ctx = makeCtx();
  try {
    const wh = createWebhook(ctx.db, { name: 'test', eventMap: { push: 'Handle push' } });
    const body = JSON.stringify({ ref: 'main', commits: 1 });
    const ts = Date.now();
    const sig = sign(wh.secret, ts, body);

    const r1 = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: body,
      signature: sig,
      timestamp: String(ts),
      deliveryId: 'delivery-1',
      eventType: 'push',
    });
    assert.equal(r1.status, 202);
    const taskId = (r1.body as { taskId: string }).taskId;
    assert.ok(taskId);

    // Same delivery id → idempotent, no second task.
    const r2 = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: body,
      signature: sig,
      timestamp: String(ts),
      deliveryId: 'delivery-1',
      eventType: 'push',
    });
    assert.equal(r2.status, 200);
    assert.equal((r2.body as { duplicate: boolean }).duplicate, true);
    const tasks = ctx.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE provenance LIKE 'webhook:%'").get() as {
      n: number;
    };
    assert.equal(Number(tasks.n), 1);
  } finally {
    closeCtx(ctx);
  }
});

test('bad signature and stale timestamp rejected (replay protection)', () => {
  const ctx = makeCtx();
  try {
    const wh = createWebhook(ctx.db, { name: 'test2' });
    const body = '{"a":1}';

    const bad = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: body,
      signature: 'sha256=deadbeef',
      timestamp: String(Date.now()),
      deliveryId: 'd-bad',
    });
    assert.equal(bad.status, 401);

    const staleTs = Date.now() - 10 * 60 * 1000; // outside 5-minute window
    const stale = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: body,
      signature: sign(wh.secret, staleTs, body),
      timestamp: String(staleTs),
      deliveryId: 'd-stale',
    });
    assert.equal(stale.status, 401);

    const noSig = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: body,
      deliveryId: 'd-nosig',
    });
    assert.equal(noSig.status, 401);
  } finally {
    closeCtx(ctx);
  }
});

test('unknown webhook token → 404; oversized body → 413', () => {
  const ctx = makeCtx();
  try {
    const r = handleWebhook(ctx.db, ctx.hub, 'nope', { rawBody: '{}' });
    assert.equal(r.status, 404);

    const wh = createWebhook(ctx.db, { name: 'big' });
    const big = handleWebhook(ctx.db, ctx.hub, wh.path_token, {
      rawBody: JSON.stringify({ x: 'y'.repeat(110_000) }),
      signature: 'sha256=x',
      timestamp: String(Date.now()),
      deliveryId: 'd-big',
    });
    assert.equal(big.status, 413);
  } finally {
    closeCtx(ctx);
  }
});

test('rate limiter trips after the configured burst', () => {
  const token = 'rl-test-token';
  for (let i = 0; i < 60; i++) assert.equal(rateLimit(token), true);
  assert.equal(rateLimit(token), false);
});

test('verifySignature unit: length mismatch does not throw', () => {
  const r = verifySignature('secret', 'body', 'sha256=short', String(Date.now()));
  assert.equal(r.ok, false);
});
