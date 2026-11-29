import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, markVerified, closeCtx, type TestCtx } from './helpers.js';
import { TierARouter } from '../src/providers/router.js';
import { ProviderError, type ProviderRow, type NormalizedChat } from '../src/providers/types.js';

// PART 12 B — strict router behavior (11..19), upstreams mocked.

type Fetch = (p: ProviderRow) => Promise<NormalizedChat>;

function routerWith(ctx: TestCtx, fetchChat: Fetch): TierARouter {
  return new TierARouter({ db: ctx.db, cfg: ctx.cfg, fetchChat });
}

const ok = (content: string): NormalizedChat => ({ content, model: 'fake-model' });

test('11+12: selects only VERIFIED_TIER_A, never unverified', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    // kilo/kepler/ai-horde remain NEEDS_REVIEW — they must never be selected.
    const router = routerWith(ctx, async () => ok('hi'));
    const res = await router.route({ messages: [{ role: 'user', content: 'hey' }] });
    assert.ok(res.ok);
    if (res.ok) assert.equal(res.providerId, 'pollinations');
  } finally {
    closeCtx(ctx);
  }
});

test('13: no verified provider → explicit NO_TIER_A_PROVIDER', async () => {
  const ctx = makeCtx();
  try {
    const router = routerWith(ctx, async () => ok('x'));
    const res = await router.route({ messages: [{ role: 'user', content: 'hey' }] });
    assert.ok(!res.ok);
    if (!res.ok) {
      assert.equal(res.code, 'NO_TIER_A_PROVIDER');
      assert.match(res.message, /No verified Tier-A provider/);
    }
  } finally {
    closeCtx(ctx);
  }
});

test('14+15: rate limit → cooldown → bounded fallback to next verified', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    markVerified(ctx.db, 'ai-horde', ['any']);
    let pollinationsCalls = 0;
    const router = routerWith(ctx, async (p) => {
      if (p.id === 'pollinations') {
        pollinationsCalls += 1;
        throw new ProviderError('rate_limit', 'rate limited (429)', {
          status: 429,
          retryAfterMs: 1000,
        });
      }
      return ok('horde says ok');
    });
    const res = await router.route({ messages: [{ role: 'user', content: 'hey' }] });
    assert.ok(res.ok);
    if (res.ok) {
      assert.equal(res.providerId, 'ai-horde');
      assert.ok(res.explanation.fallbacks.some((f) => f.providerId === 'pollinations'));
      assert.match(res.explanation.fallbacks[0].reason, /rate limited/);
    }
    assert.equal(pollinationsCalls, 1);
    assert.ok(router.cooldownRemaining('pollinations') > 0);

    // Next route skips the cooling provider without another upstream call.
    const res2 = await router.route({ messages: [{ role: 'user', content: 'again' }] });
    assert.ok(res2.ok);
    if (res2.ok) assert.equal(res2.providerId, 'ai-horde');
    assert.equal(pollinationsCalls, 1);
  } finally {
    closeCtx(ctx);
  }
});

test('16: all verified failing → UPSTREAM_FAILED (no silent substitute)', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    const router = routerWith(ctx, async () => {
      throw new ProviderError('unavailable', 'boom');
    });
    const res = await router.route({ messages: [{ role: 'user', content: 'x' }] });
    assert.ok(!res.ok);
    if (!res.ok) assert.equal(res.code, 'UPSTREAM_FAILED');
  } finally {
    closeCtx(ctx);
  }
});

test('17: manual selection cannot bypass eligibility', async () => {
  const ctx = makeCtx();
  try {
    const router = routerWith(ctx, async () => ok('x'));
    const res = await router.route({
      messages: [{ role: 'user', content: 'x' }],
      policy: 'manual',
      providerId: 'kilo', // NEEDS_REVIEW
    });
    assert.ok(!res.ok);
    if (!res.ok) assert.equal(res.code, 'ELIGIBILITY_REJECTED');
  } finally {
    closeCtx(ctx);
  }
});

test('18: tampered model id rejected even on a verified provider', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']); // registry: only "openai"
    const router = routerWith(ctx, async () => ok('x'));
    const res = await router.route({
      messages: [{ role: 'user', content: 'x' }],
      policy: 'manual',
      providerId: 'pollinations',
      model: 'gpt-4-tampered', // not in the verified registry
    });
    assert.ok(!res.ok);
    if (!res.ok) assert.equal(res.code, 'INELIGIBLE_MODEL');
  } finally {
    closeCtx(ctx);
  }
});

test('19: routing events record real outcomes; usage never fabricated', async () => {
  const ctx = makeCtx();
  try {
    markVerified(ctx.db, 'pollinations', ['openai']);
    const router = routerWith(ctx, async () => ({ content: 'real', model: 'm' }));
    const res = await router.route({ messages: [{ role: 'user', content: 'x' }] });
    assert.ok(res.ok);
    if (res.ok) assert.equal(res.usage, undefined);
    const rows = ctx.db
      .prepare('SELECT outcome, selected_provider FROM routing_events ORDER BY id DESC LIMIT 1')
      .all() as Array<{ outcome: string; selected_provider: string }>;
    assert.equal(rows[0].outcome, 'ok');
    assert.equal(rows[0].selected_provider, 'pollinations');
  } finally {
    closeCtx(ctx);
  }
});
