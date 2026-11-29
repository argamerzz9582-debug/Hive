import type { Db } from './db.js';
import { nowIso } from './db.js';

export const FIPA_TYPES = [
  'request',
  'inform',
  'propose',
  'query',
  'agree',
  'refuse',
  'done',
] as const;
export type MessageType = (typeof FIPA_TYPES)[number];

export const MAX_HOPS = 5;
export const MAX_PAYLOAD_BYTES = 64 * 1024;

export interface MessageRow {
  id: number;
  message_id: string;
  sender: string;
  recipient: string;
  type: MessageType;
  task_id: string | null;
  correlation_id: string | null;
  hops: number;
  payload: string;
  status: 'queued' | 'delivered' | 'acked' | 'dead-letter';
  attempts: number;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
  error: string | null;
}

export class MailboxError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface SendInput {
  messageId?: string; // idempotency key
  sender: string;
  recipient: string;
  type: MessageType;
  taskId?: string;
  correlationId?: string;
  hops?: number;
  payload: Record<string, unknown>;
}

/**
 * Durable per-agent mailbox with idempotent delivery, hop limits and
 * dead-lettering. Payloads are data only — they can never grant privileges.
 */
export function sendMessage(
  db: Db,
  input: SendInput
): { row: MessageRow; duplicate: boolean } {
  if (!FIPA_TYPES.includes(input.type)) {
    throw new MailboxError('INVALID_TYPE', `invalid message type: ${input.type}`);
  }
  const payload = JSON.stringify(input.payload ?? {});
  if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new MailboxError('PAYLOAD_TOO_LARGE', 'message payload exceeds 64KB');
  }
  const hops = input.hops ?? 0;
  if (hops > MAX_HOPS) {
    throw new MailboxError('HOP_LIMIT', `hop limit exceeded (${hops} > ${MAX_HOPS})`);
  }
  const messageId = input.messageId ?? `msg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const ts = nowIso();

  const existing = db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as
    | MessageRow
    | undefined;
  if (existing) return { row: existing, duplicate: true };

  try {
    db.prepare(
      `INSERT INTO messages(message_id, sender, recipient, type, task_id, correlation_id, hops, payload, status, attempts, created_at)
       VALUES (?,?,?,?,?,?,?,?,'queued',0,?)`
    ).run(
      messageId,
      input.sender,
      input.recipient,
      input.type,
      input.taskId ?? null,
      input.correlationId ?? null,
      hops,
      payload,
      ts
    );
  } catch (err) {
    if (String(err).includes('UNIQUE')) {
      const row = db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as unknown as MessageRow;
      return { row, duplicate: true };
    }
    throw err;
  }
  const row = db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as unknown as MessageRow;
  return { row, duplicate: false };
}

export function deliver(messageId: string, db: Db): MessageRow {
  const row = db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as
    | MessageRow
    | undefined;
  if (!row) throw new MailboxError('NOT_FOUND', `message not found: ${messageId}`);
  if (row.status === 'dead-letter') {
    throw new MailboxError('DEAD_LETTER', 'message is dead-lettered');
  }
  db.prepare(
    "UPDATE messages SET status = 'delivered', delivered_at = ?, attempts = attempts + 1 WHERE message_id = ? AND status = 'queued'"
  ).run(nowIso(), messageId);
  return db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as unknown as MessageRow;
}

export function ack(messageId: string, db: Db): MessageRow {
  const row = db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as
    | MessageRow
    | undefined;
  if (!row) throw new MailboxError('NOT_FOUND', `message not found: ${messageId}`);
  if (row.status === 'dead-letter') {
    throw new MailboxError('DEAD_LETTER', 'message is dead-lettered');
  }
  db.prepare(
    "UPDATE messages SET status = 'acked', acked_at = ? WHERE message_id = ?"
  ).run(nowIso(), messageId);
  return db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId) as unknown as MessageRow;
}

/** Retry queued messages a few times, then dead-letter them. */
export function sweepRetries(db: Db, maxAttempts = 3): number {
  const rows = db
    .prepare("SELECT * FROM messages WHERE status = 'queued' AND attempts > ?")
    .all(maxAttempts) as unknown as MessageRow[];
  for (const r of rows) {
    db.prepare(
      "UPDATE messages SET status = 'dead-letter', error = 'delivery attempts exhausted' WHERE message_id = ?"
    ).run(r.message_id);
  }
  return rows.length;
}

export function listMessages(
  db: Db,
  filter: { recipient?: string; sender?: string; status?: string; taskId?: string } = {}
): MessageRow[] {
  let sql = 'SELECT * FROM messages WHERE 1=1';
  const params: string[] = [];
  if (filter.recipient) {
    sql += ' AND recipient = ?';
    params.push(filter.recipient);
  }
  if (filter.sender) {
    sql += ' AND sender = ?';
    params.push(filter.sender);
  }
  if (filter.status) {
    sql += ' AND status = ?';
    params.push(filter.status);
  }
  if (filter.taskId) {
    sql += ' AND task_id = ?';
    params.push(filter.taskId);
  }
  sql += ' ORDER BY id DESC LIMIT 200';
  return db.prepare(sql).all(...params) as unknown as MessageRow[];
}
