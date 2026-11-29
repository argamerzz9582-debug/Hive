import type { Db } from './db.js';
import { nowIso } from './db.js';

export type TaskStatus = 'todo' | 'doing' | 'blocked' | 'review' | 'done' | 'failed';

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: number;
  depends_on: string;
  assigned_to: string | null;
  created_by: string;
  retry_count: number;
  max_retries: number;
  due_at: string | null;
  result: string | null;
  provenance: string | null;
  approval_required: number;
  version: number;
  created_at: string;
  updated_at: string;
}

const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  todo: ['doing', 'blocked', 'failed'],
  doing: ['review', 'done', 'blocked', 'failed', 'todo'],
  blocked: ['todo', 'doing', 'failed'],
  review: ['done', 'todo', 'failed'],
  done: [],
  failed: ['todo'], // retry path
};

export class TaskError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function parseDeps(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function dependenciesSatisfied(db: Db, task: TaskRow): boolean {
  const deps = parseDeps(task.depends_on);
  if (deps.length === 0) return true;
  for (const dep of deps) {
    const row = db.prepare('SELECT status FROM tasks WHERE id = ?').get(dep) as
      | { status: string }
      | undefined;
    if (!row || row.status !== 'done') return false;
  }
  return true;
}

export function createTask(
  db: Db,
  input: {
    id?: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: number;
    dependsOn?: string[];
    assignedTo?: string | null;
    createdBy?: string;
    dueAt?: string | null;
    provenance?: string;
    approvalRequired?: boolean;
    maxRetries?: number;
  }
): TaskRow {
  const id = input.id ?? `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  for (const dep of input.dependsOn ?? []) {
    const exists = db.prepare('SELECT id FROM tasks WHERE id = ?').get(dep);
    if (!exists) throw new TaskError('DEPENDENCY_MISSING', `dependency not found: ${dep}`);
  }
  const ts = nowIso();
  db.prepare(
    `INSERT INTO tasks(id, title, description, status, priority, depends_on, assigned_to, created_by,
       retry_count, max_retries, due_at, provenance, approval_required, version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,0,?,?,?,?,1,?,?)`
  ).run(
    id,
    input.title,
    input.description ?? null,
    input.status ?? 'todo',
    input.priority ?? 2,
    JSON.stringify(input.dependsOn ?? []),
    input.assignedTo ?? null,
    input.createdBy ?? 'user',
    input.maxRetries ?? 2,
    input.dueAt ?? null,
    input.provenance ?? null,
    input.approvalRequired ? 1 : 0,
    ts,
    ts
  );
  return getTask(db, id);
}

export function getTask(db: Db, id: string): TaskRow {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
  if (!row) throw new TaskError('NOT_FOUND', `task not found: ${id}`);
  return row;
}

export function listTasks(db: Db, filter: { status?: string; assignedTo?: string } = {}): TaskRow[] {
  let sql = 'SELECT * FROM tasks WHERE 1=1';
  const params: Array<string> = [];
  if (filter.status) {
    sql += ' AND status = ?';
    params.push(filter.status);
  }
  if (filter.assignedTo) {
    sql += ' AND assigned_to = ?';
    params.push(filter.assignedTo);
  }
  sql += ' ORDER BY priority ASC, created_at ASC';
  return db.prepare(sql).all(...params) as unknown as TaskRow[];
}

export function transitionTask(
  db: Db,
  id: string,
  to: TaskStatus,
  opts: {
    expectedVersion?: number;
    result?: string;
    reason?: string;
    assign?: string | null;
    bumpRetry?: boolean;
  } = {}
): TaskRow {
  const task = getTask(db, id);
  if (opts.expectedVersion !== undefined && opts.expectedVersion !== task.version) {
    throw new TaskError(
      'CONFLICT',
      `task ${id} changed elsewhere (version ${task.version} != expected ${opts.expectedVersion})`
    );
  }
  if (!TRANSITIONS[task.status].includes(to)) {
    throw new TaskError(
      'INVALID_TRANSITION',
      `cannot move task ${id} from ${task.status} to ${to}`
    );
  }
  if (to === 'doing' && !dependenciesSatisfied(db, task)) {
    throw new TaskError('DEPENDENCIES_BLOCKED', `task ${id} has unfinished dependencies`);
  }
  // Approval gate: entering review arms the gate; done requires approval.
  if (to === 'done' && task.approval_required) {
    const ap = db
      .prepare("SELECT value FROM settings_kv WHERE key = ?")
      .get(`approval:${id}`) as { value?: string } | undefined;
    if (!ap || String(ap.value) !== '1') {
      throw new TaskError(
        'APPROVAL_REQUIRED',
        `task ${id} requires approval before it can be marked done`
      );
    }
  }
  const ts = nowIso();
  const changed = db
    .prepare(
      `UPDATE tasks SET status = ?, version = version + 1, updated_at = ?,
         result = COALESCE(?, result),
         assigned_to = CASE WHEN ? THEN assigned_to ELSE COALESCE(?, assigned_to) END,
         retry_count = retry_count + ?,
         approval_required = CASE WHEN ? THEN 1 ELSE approval_required END
       WHERE id = ? AND version = ?`
    )
    .run(
      to,
      ts,
      opts.result ?? null,
      opts.assign === undefined ? 1 : 0,
      opts.assign ?? null,
      opts.bumpRetry ? 1 : 0,
      to === 'review' ? 1 : 0,
      id,
      task.version
    );
  if (changed.changes === 0) {
    throw new TaskError('CONFLICT', `task ${id} changed concurrently`);
  }
  return getTask(db, id);
}
