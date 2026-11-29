import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, closeCtx } from './helpers.js';
import {
  acquireLease,
  heartbeatLease,
  releaseLease,
  sweepStaleLeases,
  LeaseError,
} from '../src/leases.js';

// PART 12 C — file leases (25, 26)

test('25: concurrent write lease prevents conflicting writes', () => {
  const ctx = makeCtx();
  try {
    const a = acquireLease(ctx.db, 'docs/a.md', 'agent_a');
    assert.equal(a.agent_id, 'agent_a');
    // Second agent must be refused while the lease is live.
    assert.throws(
      () => acquireLease(ctx.db, 'docs/a.md', 'agent_b'),
      (err: unknown) => err instanceof LeaseError && err.code === 'LEASE_HELD'
    );
    // Same agent can refresh its own lease.
    const again = acquireLease(ctx.db, 'docs/a.md', 'agent_a');
    assert.equal(again.agent_id, 'agent_a');
    // Heartbeat keeps it alive; release frees it for agent_b.
    heartbeatLease(ctx.db, 'docs/a.md', 'agent_a');
    assert.equal(releaseLease(ctx.db, 'docs/a.md', 'agent_a'), true);
    const b = acquireLease(ctx.db, 'docs/a.md', 'agent_b');
    assert.equal(b.agent_id, 'agent_b');
  } finally {
    closeCtx(ctx);
  }
});

test('26: stale lease recovers safely', () => {
  const ctx = makeCtx();
  try {
    acquireLease(ctx.db, 'docs/b.md', 'agent_crashed', { ttlMs: 5000 });
    // Simulate expiry (crash without release).
    ctx.db
      .prepare("UPDATE file_leases SET expires_at = '2000-01-01T00:00:00.000Z' WHERE path = 'docs/b.md'")
      .run();
    const swept = sweepStaleLeases(ctx.db);
    assert.equal(swept, 1);
    const b = acquireLease(ctx.db, 'docs/b.md', 'agent_fresh');
    assert.equal(b.agent_id, 'agent_fresh');
  } finally {
    closeCtx(ctx);
  }
});

test('foreign agent cannot heartbeat or release a lease it does not hold', () => {
  const ctx = makeCtx();
  try {
    acquireLease(ctx.db, 'docs/c.md', 'agent_a');
    assert.throws(() => heartbeatLease(ctx.db, 'docs/c.md', 'agent_b'), LeaseError);
    assert.equal(releaseLease(ctx.db, 'docs/c.md', 'agent_b'), false);
  } finally {
    closeCtx(ctx);
  }
});
