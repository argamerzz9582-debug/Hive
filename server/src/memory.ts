import type { Db } from './db.js';
import { nowIso } from './db.js';

export interface MemoryRow {
  id: string;
  scope: string;
  title: string;
  body: string;
  source: string | null;
  author: string | null;
  confidence: string | null;
  tags: string;
  created_at: string;
  updated_at: string;
}

export const MAX_MEMORY_BYTES = 32 * 1024;

export function addMemory(
  db: Db,
  input: {
    id?: string;
    scope?: string;
    title: string;
    body: string;
    source?: string;
    author?: string;
    confidence?: string;
    tags?: string[];
  }
): MemoryRow {
  if (Buffer.byteLength(input.body, 'utf8') > MAX_MEMORY_BYTES) {
    throw new Error('memory body exceeds 32KB');
  }
  const id = input.id ?? `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ts = nowIso();
  db.prepare(
    `INSERT INTO memory(id, scope, title, body, source, author, confidence, tags, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    input.scope ?? 'project',
    input.title,
    input.body,
    input.source ?? null,
    input.author ?? null,
    input.confidence ?? null,
    JSON.stringify(input.tags ?? []),
    ts,
    ts
  );
  return getMemory(db, id);
}

export function getMemory(db: Db, id: string): MemoryRow {
  const row = db.prepare('SELECT * FROM memory WHERE id = ?').get(id) as MemoryRow | undefined;
  if (!row) throw new Error(`memory not found: ${id}`);
  return row;
}

/** Markdown-first search: title/body LIKE across scopes (FTS optional later). */
export function searchMemory(
  db: Db,
  q: string,
  opts: { scope?: string; limit?: number } = {}
): MemoryRow[] {
  const limit = Math.min(opts.limit ?? 50, 200);
  if (!q.trim()) {
    let sql = 'SELECT * FROM memory';
    const params: string[] = [];
    if (opts.scope) {
      sql += ' WHERE scope = ?';
      params.push(opts.scope);
    }
    sql += ' ORDER BY updated_at DESC LIMIT ?';
    params.push(String(limit));
    return db.prepare(sql).all(...params) as unknown as MemoryRow[];
  }
  const like = `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const params: string[] = [like, like];
  let sql =
    "SELECT * FROM memory WHERE (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')";
  if (opts.scope) {
    sql += ' AND scope = ?';
    params.push(opts.scope);
  }
  sql += ' ORDER BY updated_at DESC LIMIT ?';
  params.push(String(limit));
  return db.prepare(sql).all(...params) as unknown as MemoryRow[];
}

export function deleteMemory(db: Db, id: string): boolean {
  const info = db.prepare('DELETE FROM memory WHERE id = ?').run(id);
  return info.changes > 0;
}
