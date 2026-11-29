import type { Db } from './db.js';
import { nowIso } from './db.js';

export interface LeaseRow {
  path: string;
  agent_id: string;
  task_id: string | null;
  acquired_at: string;
  heartbeat_at: string;
  expires_at: string;
}

export class LeaseError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const DEFAULT_TTL_MS = 30_000;

/**
 * Single-writer-per-file leases with expiry, heartbeat and stale recovery.
 * Two agents can never hold the same path at once.
 */
export function acquireLease(
  db: Db,
  path: string,
  agentId: string,
  opts: { taskId?: string; ttlMs?: number } = {}
): LeaseRow {
  const now = Date.now();
  const ts = new Date(now).toISOString();
  const expires = new Date(now + (opts.ttlMs ?? DEFAULT_TTL_MS)).toISOString();

  const existing = db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as
    | LeaseRow
    | undefined;
  if (existing) {
    const heldByOther = existing.agent_id !== agentId;
    const stale = Date.parse(existing.expires_at) <= now;
    if (heldByOther && !stale) {
      throw new LeaseError(
        'LEASE_HELD',
        `path locked by ${existing.agent_id} until ${existing.expires_at}`
      );
    }
    db.prepare(
      'UPDATE file_leases SET agent_id = ?, task_id = ?, acquired_at = ?, heartbeat_at = ?, expires_at = ? WHERE path = ?'
    ).run(agentId, opts.taskId ?? null, ts, ts, expires, path);
    return db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as unknown as LeaseRow;
  }
  db.prepare(
    'INSERT INTO file_leases(path, agent_id, task_id, acquired_at, heartbeat_at, expires_at) VALUES (?,?,?,?,?,?)'
  ).run(path, agentId, opts.taskId ?? null, ts, ts, expires);
  return db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as unknown as LeaseRow;
}

export function heartbeatLease(db: Db, path: string, agentId: string, ttlMs = DEFAULT_TTL_MS): LeaseRow {
  const existing = db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as
    | LeaseRow
    | undefined;
  if (!existing) throw new LeaseError('NO_LEASE', `no lease on ${path}`);
  if (existing.agent_id !== agentId) {
    throw new LeaseError('LEASE_HELD', `lease on ${path} held by ${existing.agent_id}`);
  }
  const ts = nowIso();
  const expires = new Date(Date.now() + ttlMs).toISOString();
  db.prepare('UPDATE file_leases SET heartbeat_at = ?, expires_at = ? WHERE path = ?').run(
    ts,
    expires,
    path
  );
  return db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as unknown as LeaseRow;
}

export function releaseLease(db: Db, path: string, agentId: string): boolean {
  const info = db
    .prepare('DELETE FROM file_leases WHERE path = ? AND agent_id = ?')
    .run(path, agentId);
  return info.changes > 0;
}

/** Remove expired leases (crash recovery). Returns number reclaimed. */
export function sweepStaleLeases(db: Db): number {
  const info = db.prepare('DELETE FROM file_leases WHERE expires_at <= ?').run(nowIso());
  return Number(info.changes);
}

export function assertWritable(db: Db, path: string, agentId: string): void {
  const existing = db.prepare('SELECT * FROM file_leases WHERE path = ?').get(path) as
    | LeaseRow
    | undefined;
  if (!existing) throw new LeaseError('NO_LEASE', `acquire a lease before writing ${path}`);
  if (existing.agent_id !== agentId) {
    throw new LeaseError('LEASE_HELD', `lease on ${path} held by ${existing.agent_id}`);
  }
  if (Date.parse(existing.expires_at) <= Date.now()) {
    throw new LeaseError('LEASE_EXPIRED', `lease on ${path} expired`);
  }
}
