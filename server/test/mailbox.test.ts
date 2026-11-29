import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, closeCtx } from './helpers.js';
import {
  sendMessage,
  deliver,
  ack,
  sweepRetries,
  MAX_HOPS,
  MailboxError,
} from '../src/mailbox.js';

// PART 12 C — mailbox (22, 23)

test('22: mailbox delivery is idempotent on message_id', () => {
  const ctx = makeCtx();
  try {
    const a = sendMessage(ctx.db, {
      messageId: 'fixed-id-1',
      sender: 'user',
      recipient: 'agent_x',
      type: 'request',
      payload: { content: 'hello' },
    });
    const b = sendMessage(ctx.db, {
      messageId: 'fixed-id-1',
      sender: 'user',
      recipient: 'agent_x',
      type: 'request',
      payload: { content: 'hello' },
    });
    assert.equal(a.duplicate, false);
    assert.equal(b.duplicate, true);
    assert.equal(b.row.id, a.row.id);
    const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number };
    assert.equal(Number(count.n), 1);
  } finally {
    closeCtx(ctx);
  }
});

test('23: hop limit prevents infinite delegation', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () =>
        sendMessage(ctx.db, {
          sender: 'a',
          recipient: 'b',
          type: 'inform',
          hops: MAX_HOPS + 1,
          payload: {},
        }),
      (err: unknown) => err instanceof MailboxError && err.code === 'HOP_LIMIT'
    );
    // At the limit it is accepted; the next hop is refused.
    const atLimit = sendMessage(ctx.db, {
      messageId: 'hops-at-limit',
      sender: 'a',
      recipient: 'b',
      type: 'inform',
      hops: MAX_HOPS,
      payload: {},
    });
    assert.equal(atLimit.row.hops, MAX_HOPS);
  } finally {
    closeCtx(ctx);
  }
});

test('oversized payload rejected (64KB cap)', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () =>
        sendMessage(ctx.db, {
          sender: 'a',
          recipient: 'b',
          type: 'inform',
          payload: { blob: 'x'.repeat(70_000) },
        }),
      (err: unknown) => err instanceof MailboxError && err.code === 'PAYLOAD_TOO_LARGE'
    );
  } finally {
    closeCtx(ctx);
  }
});

test('deliver → ack lifecycle + dead-letter sweep', () => {
  const ctx = makeCtx();
  try {
    const { row } = sendMessage(ctx.db, {
      messageId: 'lifecycle-1',
      sender: 'user',
      recipient: 'agent',
      type: 'request',
      payload: { content: 'go' },
    });
    assert.equal(row.status, 'queued');
    const d = deliver(row.message_id, ctx.db);
    assert.equal(d.status, 'delivered');
    const a = ack(row.message_id, ctx.db);
    assert.equal(a.status, 'acked');

    // Exhausted retries → dead-letter
    ctx.db
      .prepare("UPDATE messages SET status = 'queued', attempts = 5 WHERE message_id = ?")
      .run('lifecycle-1');
    const swept = sweepRetries(ctx.db, 3);
    assert.equal(swept, 1);
    const after = ctx.db
      .prepare("SELECT status FROM messages WHERE message_id = 'lifecycle-1'")
      .get() as { status: string };
    assert.equal(after.status, 'dead-letter');
  } finally {
    closeCtx(ctx);
  }
});

test('invalid message type rejected', () => {
  const ctx = makeCtx();
  try {
    assert.throws(
      () =>
        sendMessage(ctx.db, {
          sender: 'a',
          recipient: 'b',
          type: 'shout' as never,
          payload: {},
        }),
      (err: unknown) => err instanceof MailboxError && err.code === 'INVALID_TYPE'
    );
  } finally {
    closeCtx(ctx);
  }
});
