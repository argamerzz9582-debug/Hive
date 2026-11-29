import crypto from 'node:crypto';
import type { Db } from './db.js';
import { nowIso } from './db.js';
import type { EventHub } from './events.js';
import { createTask } from './tasks.js';

export interface WebhookRow {
  id: string;
  name: string;
  path_token: string;
  secret: string;
  event_map: string;
  enabled: number;
  created_at: string;
}

const MAX_BODY = 100 * 1024;
const REPLAY_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT = { windowMs: 60_000, max: 60 };

/** Simple per-token token-bucket (in-memory, per-process). */
const buckets = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(token: string): boolean {
  const now = Date.now();
  const b = buckets.get(token);
  if (!b || now > b.resetAt) {
    buckets.set(token, { count: 1, resetAt: now + RATE_LIMIT.windowMs });
    return true;
  }
  if (b.count >= RATE_LIMIT.max) return false;
  b.count += 1;
  return true;
}

export function createWebhook(
  db: Db,
  input: { name: string; eventMap?: Record<string, string> }
): WebhookRow & { secretOnce: string } {
  const id = `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const pathToken = crypto.randomBytes(16).toString('hex');
  const secret = crypto.randomBytes(24).toString('hex');
  db.prepare(
    'INSERT INTO webhooks(id, name, path_token, secret, event_map, enabled, created_at) VALUES (?,?,?,?,?,1,?)'
  ).run(id, input.name, pathToken, secret, JSON.stringify(input.eventMap ?? {}), nowIso());
  const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as unknown as WebhookRow;
  return { ...row, secretOnce: secret };
}

export function listWebhooks(db: Db): Array<Omit<WebhookRow, 'secret'> & { secret: 'redacted' }> {
  const rows = db.prepare('SELECT * FROM webhooks ORDER BY created_at').all() as unknown as WebhookRow[];
  return rows.map((r) => ({ ...r, secret: 'redacted' as const }));
}

export function deleteWebhook(db: Db, id: string): boolean {
  return db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0;
}

export function verifySignature(
  secret: string,
  rawBody: string,
  header: string | undefined,
  timestampHeader: string | undefined
): { ok: boolean; reason?: string } {
  if (!header?.startsWith('sha256=')) return { ok: false, reason: 'missing signature' };
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > REPLAY_WINDOW_MS) {
    return { ok: false, reason: 'stale or missing timestamp (replay window)' };
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'signature mismatch' };
  }
  return { ok: true };
}

export interface HookResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Authenticated webhook ingress: HMAC signature + replay window + delivery
 * idempotency + size cap + rate limit → optional task creation.
 */
export function handleWebhook(
  db: Db,
  hub: EventHub,
  pathToken: string,
  opts: {
    rawBody: string;
    signature?: string;
    timestamp?: string;
    deliveryId?: string;
    eventType?: string;
  }
): HookResult {
  const wh = db.prepare('SELECT * FROM webhooks WHERE path_token = ?').get(pathToken) as
    | WebhookRow
    | undefined;
  if (!wh || wh.enabled !== 1) {
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'unknown webhook' } } };
  }
  if (!rateLimit(pathToken)) {
    return { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'slow down' } } };
  }
  if (Buffer.byteLength(opts.rawBody, 'utf8') > MAX_BODY) {
    return { status: 413, body: { error: { code: 'TOO_LARGE', message: 'body exceeds 100KB' } } };
  }
  const sig = verifySignature(wh.secret, opts.rawBody, opts.signature, opts.timestamp);
  const deliveryId = opts.deliveryId ?? crypto.createHash('sha256').update(opts.rawBody).digest('hex').slice(0, 32);

  // Idempotency: the same delivery id never processes twice.
  const existing = db
    .prepare('SELECT id FROM webhook_events WHERE delivery_id = ?')
    .get(deliveryId);
  if (existing) {
    return { status: 200, body: { duplicate: true, deliveryId } };
  }

  if (!sig.ok) {
    db.prepare(
      `INSERT INTO webhook_events(webhook_id, delivery_id, signature_ok, received_at, status, error, size, payload)
       VALUES (?,?,?,?, 'rejected', ?, ?, ?)`
    ).run(wh.id, deliveryId, 0, nowIso(), sig.reason ?? 'invalid', Buffer.byteLength(opts.rawBody), opts.rawBody.slice(0, 2000));
    hub.publish('webhook.rejected', { webhookId: wh.id, reason: sig.reason });
    return { status: 401, body: { error: { code: 'BAD_SIGNATURE', message: sig.reason ?? 'invalid' } } };
  }

  let taskId: string | null = null;
  let status = 'accepted';
  let error: string | null = null;
  try {
    const map = JSON.parse(wh.event_map) as Record<string, string>;
    const eventType = opts.eventType ?? 'ping';
    if (map[eventType] !== 'ignore') {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(opts.rawBody) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      const task = createTask(db, {
        title: (map[eventType] ?? `Webhook: ${eventType}`).slice(0, 180),
        description: `Delivery ${deliveryId}\n${opts.rawBody.slice(0, 4000)}`,
        createdBy: 'webhook',
        provenance: `webhook:${wh.id}:${deliveryId}`,
        priority: 3,
      });
      taskId = task.id;
      hub.publish('task.created', { taskId: task.id, by: 'webhook', eventType });
    }
  } catch (err) {
    status = 'error';
    error = String(err);
  }

  db.prepare(
    `INSERT INTO webhook_events(webhook_id, delivery_id, signature_ok, received_at, status, error, size, payload)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(wh.id, deliveryId, 1, nowIso(), status, error, Buffer.byteLength(opts.rawBody), opts.rawBody.slice(0, 2000));
  hub.publish('webhook.received', { webhookId: wh.id, deliveryId, status, taskId });
  return { status: 202, body: { accepted: true, deliveryId, taskId } };
}
