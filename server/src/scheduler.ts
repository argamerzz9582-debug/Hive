import crypto from 'node:crypto';
import type { Db } from './db.js';
import { nowIso } from './db.js';
import type { EventHub } from './events.js';
import { createTask } from './tasks.js';

export interface ScheduleRow {
  id: string;
  name: string;
  kind: 'once' | 'interval' | 'daily';
  spec: string;
  timezone: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  running: number;
  enabled: number;
  paused: number;
  payload: string;
  run_count: number;
  created_at: string;
  updated_at: string;
  updated_at_dup?: never;
}

export interface ScheduleInput {
  name: string;
  kind: 'once' | 'interval' | 'daily';
  /** once: {at ISO} · interval: {everyMs} · daily: {time "HH:MM"} */
  spec: Record<string, unknown>;
  timezone?: string;
  payload?: Record<string, unknown>;
  enabled?: boolean;
}

export class ScheduleError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function computeNext(row: { kind: string; spec: Record<string, unknown> }, from = new Date()): string {
  if (row.kind === 'once') {
    const at = String(row.spec.at ?? '');
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  if (row.kind === 'interval') {
    const every = Number(row.spec.everyMs);
    if (!Number.isFinite(every) || every < 1000) {
      throw new ScheduleError('BAD_SPEC', 'interval requires everyMs >= 1000');
    }
    return new Date(from.getTime() + every).toISOString();
  }
  if (row.kind === 'daily') {
    const time = String(row.spec.time ?? '');
    const m = time.match(/^(\d{2}):(\d{2})$/);
    if (!m) throw new ScheduleError('BAD_SPEC', 'daily requires spec.time = "HH:MM"');
    const next = new Date(from);
    next.setUTCHours(Number(m[1]), Number(m[2]), 0, 0);
    if (next.getTime() <= from.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString();
  }
  throw new ScheduleError('BAD_KIND', `unknown schedule kind: ${row.kind}`);
}

export function createSchedule(db: Db, input: ScheduleInput): ScheduleRow {
  const id = `sch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const spec = input.spec;
  const probe = computeNext({ kind: input.kind, spec });
  if (!probe) throw new ScheduleError('BAD_SPEC', 'cannot compute next run');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO schedules(id, name, kind, spec, timezone, next_run_at, enabled, paused, payload, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    input.name,
    input.kind,
    JSON.stringify(spec),
    input.timezone ?? 'UTC',
    probe,
    input.enabled === false ? 0 : 1,
    0,
    JSON.stringify(input.payload ?? {}),
    ts,
    ts
  );
  return getSchedule(db, id);
}

export function getSchedule(db: Db, id: string): ScheduleRow {
  const row = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as ScheduleRow | undefined;
  if (!row) throw new ScheduleError('NOT_FOUND', `schedule not found: ${id}`);
  return row;
}

export function listSchedules(db: Db): ScheduleRow[] {
  return db.prepare('SELECT * FROM schedules ORDER BY created_at').all() as unknown as ScheduleRow[];
}

export function setScheduleState(
  db: Db,
  id: string,
  state: { paused?: boolean; enabled?: boolean }
): ScheduleRow {
  const row = getSchedule(db, id);
  db.prepare(
    'UPDATE schedules SET paused = ?, enabled = ?, updated_at = ? WHERE id = ?'
  ).run(
    state.paused === undefined ? row.paused : state.paused ? 1 : 0,
    state.enabled === undefined ? row.enabled : state.enabled ? 1 : 0,
    nowIso(),
    id
  );
  return getSchedule(db, id);
}

/**
 * Durable ticker: runs due schedules exactly once per due window.
 * `running` + persisted `next_run_at` prevent duplicate execution after a
 * restart (a missed window is caught up once, then rescheduled).
 */
export function startScheduler(
  db: Db,
  hub: EventHub,
  opts: { tickMs?: number } = {}
): () => void {
  const tickMs = opts.tickMs ?? 5_000;
  const timer = setInterval(() => {
    try {
      tickOnce(db, hub);
    } catch (err) {
      hub.publish('scheduler.error', { error: String(err) });
    }
  }, tickMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function tickOnce(db: Db, hub: EventHub): number {
  const due = db
    .prepare(
      `SELECT * FROM schedules
       WHERE enabled = 1 AND paused = 0 AND running = 0
         AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at LIMIT 10`
    )
    .all(nowIso()) as unknown as ScheduleRow[];

  for (const row of due) {
    const spec = JSON.parse(row.spec) as Record<string, unknown>;
    db.prepare('UPDATE schedules SET running = 1, updated_at = ? WHERE id = ?').run(nowIso(), row.id);
    const runStart = nowIso();
    let status = 'ok';
    let error: string | null = null;
    let taskId: string | null = null;
    try {
      const payload = JSON.parse(row.payload) as Record<string, unknown>;
      const task = createTask(db, {
        title: String(payload.title ?? `Scheduled: ${row.name}`),
        description: payload.description ? String(payload.description) : `Triggered by schedule ${row.id}`,
        createdBy: 'scheduler',
        provenance: `schedule:${row.id}`,
        priority: 3,
      });
      taskId = task.id;
      hub.publish('task.created', { taskId: task.id, by: 'scheduler', scheduleId: row.id });
    } catch (err) {
      status = 'error';
      error = String(err);
    }
    db.prepare(
      'INSERT INTO schedule_runs(schedule_id, started_at, finished_at, status, error, task_id) VALUES (?,?,?,?,?,?)'
    ).run(row.id, runStart, nowIso(), status, error, taskId);

    // Reschedule — 'once' disables itself after firing.
    const next =
      row.kind === 'once'
        ? null
        : computeNext({ kind: row.kind, spec }, new Date(Math.max(Date.parse(row.next_run_at ?? nowIso()), Date.now())));
    db.prepare(
      `UPDATE schedules SET running = 0, last_run_at = ?, last_status = ?, run_count = run_count + 1,
         next_run_at = ?, enabled = CASE WHEN ? THEN enabled ELSE 0 END, updated_at = ? WHERE id = ?`
    ).run(
      nowIso(),
      status,
      next || null,
      row.kind === 'once' ? 1 : 0,
      nowIso(),
      row.id
    );
    hub.publish('schedule.executed', { scheduleId: row.id, status, taskId, nextRunAt: next });
  }
  return due.length;
}
