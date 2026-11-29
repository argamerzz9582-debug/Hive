import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type Db = DatabaseSync;

/**
 * Versioned migrations. Append only — never edit an applied migration.
 * Booleans are stored as 0/1 (node:sqlite rejects boolean params).
 */
const MIGRATIONS: string[] = [
  // v1 — core schema
  `
  CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    adapter TEXT NOT NULL,
    auth_required INTEGER NOT NULL DEFAULT 0,
    signup_required INTEGER NOT NULL DEFAULT 0,
    oauth_required INTEGER NOT NULL DEFAULT 0,
    cookie_or_session_required INTEGER NOT NULL DEFAULT 0,
    payment_required INTEGER NOT NULL DEFAULT 0,
    terms_url TEXT,
    docs_url TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    eligibility TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
    eligibility_reason TEXT,
    verification_method TEXT,
    evidence_url TEXT,
    confidence TEXT,
    last_checked_at TEXT,
    last_success_at TEXT,
    last_failure_reason TEXT,
    rate_limit_summary TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE provider_models (
    provider_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    display_name TEXT,
    context_window INTEGER,
    modalities TEXT,
    streaming INTEGER NOT NULL DEFAULT 0,
    tools INTEGER NOT NULL DEFAULT 0,
    limitations TEXT,
    last_seen_at TEXT,
    PRIMARY KEY (provider_id, model_id)
  );

  CREATE TABLE provider_health (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id TEXT NOT NULL,
    ok INTEGER NOT NULL,
    latency_ms INTEGER,
    error TEXT,
    checked_at TEXT NOT NULL
  );

  CREATE TABLE eligibility_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id TEXT NOT NULL,
    model_id TEXT,
    eligibility_status TEXT NOT NULL,
    auth_required INTEGER NOT NULL DEFAULT 0,
    signup_required INTEGER NOT NULL DEFAULT 0,
    oauth_required INTEGER NOT NULL DEFAULT 0,
    cookie_or_session_required INTEGER NOT NULL DEFAULT 0,
    payment_required INTEGER NOT NULL DEFAULT 0,
    verification_method TEXT,
    evidence_url TEXT,
    terms_url TEXT,
    last_checked_at TEXT,
    last_success_at TEXT,
    last_failure_reason TEXT,
    rate_limit_summary TEXT,
    confidence TEXT,
    notes TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE discovery_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_name TEXT NOT NULL,
    endpoint TEXT,
    source_repo TEXT NOT NULL,
    source_path TEXT,
    source_section TEXT,
    discovered_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
    notes TEXT
  );

  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    system_prompt TEXT,
    engine TEXT NOT NULL DEFAULT 'free-route',
    model TEXT NOT NULL DEFAULT 'auto',
    status TEXT NOT NULL DEFAULT 'idle',
    workspace TEXT,
    capabilities TEXT NOT NULL DEFAULT '[]',
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    stopped_at TEXT
  );

  CREATE TABLE agent_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    reason TEXT,
    task_id TEXT,
    at TEXT NOT NULL
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'todo',
    priority INTEGER NOT NULL DEFAULT 2,
    depends_on TEXT NOT NULL DEFAULT '[]',
    assigned_to TEXT,
    created_by TEXT NOT NULL DEFAULT 'user',
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 2,
    due_at TEXT,
    result TEXT,
    provenance TEXT,
    approval_required INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    type TEXT NOT NULL,
    task_id TEXT,
    correlation_id TEXT,
    hops INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    acked_at TEXT,
    error TEXT
  );

  CREATE TABLE memory (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL DEFAULT 'project',
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source TEXT,
    author TEXT,
    confidence TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE file_leases (
    path TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    task_id TEXT,
    acquired_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE file_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    agent_id TEXT,
    task_id TEXT,
    action TEXT NOT NULL,
    bytes INTEGER,
    at TEXT NOT NULL
  );

  CREATE TABLE schedules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    spec TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    next_run_at TEXT,
    last_run_at TEXT,
    last_status TEXT,
    running INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    paused INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL DEFAULT '{}',
    run_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE schedule_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schedule_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    error TEXT,
    task_id TEXT
  );

  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path_token TEXT NOT NULL UNIQUE,
    secret TEXT NOT NULL,
    event_map TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE webhook_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    signature_ok INTEGER NOT NULL,
    received_at TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    size INTEGER NOT NULL,
    payload TEXT
  );

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL
  );

  CREATE TABLE routing_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    request_id TEXT NOT NULL,
    agent_id TEXT,
    task_id TEXT,
    policy TEXT NOT NULL,
    selected_provider TEXT,
    selected_model TEXT,
    reason TEXT,
    latency_ms INTEGER,
    outcome TEXT NOT NULL,
    fallbacks TEXT NOT NULL DEFAULT '[]',
    error TEXT
  );

  CREATE TABLE settings_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX idx_tasks_status ON tasks(status);
  CREATE INDEX idx_messages_recipient ON messages(recipient, status);
  CREATE INDEX idx_events_type ON events(type);
  CREATE INDEX idx_agent_runs_agent ON agent_runs(agent_id, at);
  CREATE INDEX idx_health_provider ON provider_health(provider_id, checked_at);
  `,
];

export function openDb(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'hive.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)'
  );
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as
    | { v: number | null }
    | undefined;
  let current = row?.v ?? 0;
  while (current < MIGRATIONS.length) {
    const next = current + 1;
    const sql = MIGRATIONS[next - 1];
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        next,
        new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`migration v${next} failed: ${String(err)}`);
    }
    current = next;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
