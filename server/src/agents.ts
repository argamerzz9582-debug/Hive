import type { Db } from './db.js';
import { nowIso } from './db.js';

export type AgentStatus =
  | 'idle'
  | 'starting'
  | 'working'
  | 'waiting'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'stopped';

export interface AgentRow {
  id: string;
  name: string;
  role: string;
  system_prompt: string | null;
  engine: string;
  model: string;
  status: AgentStatus;
  workspace: string | null;
  capabilities: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  stopped_at: string | null;
}

const ALLOWED: Record<AgentStatus, AgentStatus[]> = {
  idle: ['starting', 'working', 'stopped'],
  starting: ['working', 'idle', 'failed', 'stopped'],
  working: ['waiting', 'blocked', 'completed', 'failed', 'idle', 'stopped'],
  waiting: ['working', 'idle', 'stopped', 'failed'],
  blocked: ['working', 'idle', 'stopped', 'failed'],
  completed: ['idle', 'stopped'],
  failed: ['idle', 'stopped', 'working'],
  stopped: ['idle'], // explicit restart only
};

export class AgentError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function createAgent(
  db: Db,
  input: {
    id?: string;
    name: string;
    role: string;
    systemPrompt?: string;
    engine?: string;
    model?: string;
    workspace?: string;
    capabilities?: string[];
  }
): AgentRow {
  const id = input.id ?? `agent_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO agents(id, name, role, system_prompt, engine, model, status, workspace, capabilities, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'idle',?,?,?,?)`
  ).run(
    id,
    input.name,
    input.role,
    input.systemPrompt ?? null,
    input.engine ?? 'free-route',
    input.model ?? 'auto',
    input.workspace ?? null,
    JSON.stringify(input.capabilities ?? ['task', 'memory', 'file.read']),
    ts,
    ts
  );
  return getAgent(db, id);
}

export function getAgent(db: Db, id: string): AgentRow {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow | undefined;
  if (!row) throw new AgentError('NOT_FOUND', `agent not found: ${id}`);
  return row;
}

export function listAgents(db: Db): AgentRow[] {
  return db.prepare('SELECT * FROM agents ORDER BY created_at').all() as unknown as AgentRow[];
}

export function transitionAgent(
  db: Db,
  id: string,
  to: AgentStatus,
  opts: { reason?: string; taskId?: string; error?: string } = {}
): AgentRow {
  const agent = getAgent(db, id);
  if (agent.status === to) return agent;
  if (!ALLOWED[agent.status].includes(to)) {
    throw new AgentError(
      'INVALID_TRANSITION',
      `agent ${id} cannot go from ${agent.status} to ${to}`
    );
  }
  const ts = nowIso();
  db.prepare('UPDATE agents SET status = ?, updated_at = ?, stopped_at = ?, last_error = ? WHERE id = ?').run(
    to,
    ts,
    to === 'stopped' ? ts : null,
    opts.error ?? null,
    id
  );
  db.prepare(
    'INSERT INTO agent_runs(agent_id, from_status, to_status, reason, task_id, at) VALUES (?,?,?,?,?,?)'
  ).run(id, agent.status, to, opts.reason ?? null, opts.taskId ?? null, ts);
  return getAgent(db, id);
}

export function updateAgent(
  db: Db,
  id: string,
  patch: { name?: string; model?: string; systemPrompt?: string }
): AgentRow {
  getAgent(db, id);
  const ts = nowIso();
  if (patch.name !== undefined) {
    db.prepare('UPDATE agents SET name = ?, updated_at = ? WHERE id = ?').run(patch.name, ts, id);
  }
  if (patch.model !== undefined) {
    db.prepare('UPDATE agents SET model = ?, updated_at = ? WHERE id = ?').run(patch.model, ts, id);
  }
  if (patch.systemPrompt !== undefined) {
    db.prepare('UPDATE agents SET system_prompt = ?, updated_at = ? WHERE id = ?').run(
      patch.systemPrompt,
      ts,
      id
    );
  }
  return getAgent(db, id);
}

export function agentHistory(db: Db, id: string): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT from_status, to_status, reason, task_id, at FROM agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT 50')
    .all(id) as unknown as Array<Record<string, unknown>>;
}
