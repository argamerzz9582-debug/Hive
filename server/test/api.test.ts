import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, markVerified, closeCtx } from './helpers.js';
import { buildApp } from '../src/app.js';
import { TierARouter } from '../src/providers/router.js';

// HTTP-level: auth, health, chat gate, model eligibility (13/17 via API).

test('health is public; /api requires a valid token', async () => {
  const ctx = makeCtx();
  const app = buildApp(ctx);
  try {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);

    const noAuth = await app.inject({ method: 'GET', url: '/api/status' });
    assert.equal(noAuth.statusCode, 401);

    const badAuth = await app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { authorization: 'Bearer wrong' },
    });
    assert.equal(badAuth.statusCode, 401);

    const good = await app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { authorization: 'Bearer test-token' },
    });
    assert.equal(good.statusCode, 200);
    const body = good.json() as { verifiedTierA: number };
    assert.equal(body.verifiedTierA, 0);
  } finally {
    await app.close();
    closeCtx(ctx);
  }
});

test('chat completions: 503 NO_TIER_A_PROVIDER when pool empty; 200 when verified+mocked', async () => {
  const ctx = makeCtx();
  const app = buildApp(ctx);
  try {
    const headers = { authorization: 'Bearer test-token', 'content-type': 'application/json' };
    const empty = await app.inject({
      method: 'POST',
      url: '/api/chat/completions',
      headers,
      payload: { messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(empty.statusCode, 503);
    const err = empty.json() as { error: { code: string } };
    assert.equal(err.error.code, 'NO_TIER_A_PROVIDER');

    // Verify a provider and swap the router for a mocked upstream.
    // Routes read ctx.router at request time, so reassignment is enough.
    markVerified(ctx.db, 'pollinations', ['openai']);
    ctx.router = new TierARouter({
      db: ctx.db,
      cfg: ctx.cfg,
      fetchChat: async () => ({ content: 'hello there', model: 'm' }),
    });
    const ok = await app.inject({
      method: 'POST',
      url: '/api/chat/completions',
      headers,
      payload: { messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(ok.statusCode, 200);
    const body = ok.json() as {
      choices: Array<{ message: { content: string } }>;
      usage?: unknown;
      hive: { explanation: { eligibility: string } };
    };
    assert.equal(body.choices[0].message.content, 'hello there');
    assert.equal(body.usage, undefined);
    assert.equal(body.hive.explanation.eligibility, 'VERIFIED_TIER_A');
  } finally {
    await app.close();
    closeCtx(ctx);
  }
});

test('server rejects ineligible model ids even when the client tampers', async () => {
  const ctx = makeCtx();
  const app = buildApp(ctx);
  try {
    const headers = { authorization: 'Bearer test-token', 'content-type': 'application/json' };
    // No verified providers at all → any non-auto model is ineligible.
    const res = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers,
      payload: { name: 'Tamper', role: 'Analyst', model: 'gpt-4-tampered' },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error: { code: string } };
    assert.equal(body.error.code, 'INELIGIBLE_MODEL');

    // 'auto' always allowed.
    const auto = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers,
      payload: { name: 'Honest', role: 'Analyst', model: 'auto' },
    });
    assert.equal(auto.statusCode, 200);
  } finally {
    await app.close();
    closeCtx(ctx);
  }
});

test('webhook route is reachable without bearer (signature-guarded)', async () => {
  const ctx = makeCtx();
  const app = buildApp(ctx);
  try {
    const res = await app.inject({ method: 'POST', url: '/hooks/unknown-token', payload: {} });
    assert.equal(res.statusCode, 404);
  } finally {
    await app.close();
    closeCtx(ctx);
  }
});
