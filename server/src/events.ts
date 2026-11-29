import type { Db } from './db.js';
import { nowIso } from './db.js';

export interface StoredEvent {
  id: number;
  ts: string;
  type: string;
  payload: Record<string, unknown>;
}

type Listener = (ev: StoredEvent) => void;

/** Durable event log + fan-out for WebSocket subscribers. */
export class EventHub {
  private subs = new Set<Listener>();

  constructor(private db: Db) {}

  publish(type: string, payload: Record<string, unknown>): StoredEvent {
    const ts = nowIso();
    const info = this.db
      .prepare('INSERT INTO events(ts, type, payload) VALUES (?,?,?)')
      .run(ts, type, JSON.stringify(payload));
    const ev: StoredEvent = {
      id: Number(info.lastInsertRowid),
      ts,
      type,
      payload,
    };
    for (const fn of this.subs) {
      try {
        fn(ev);
      } catch {
        /* a broken listener must not break the bus */
      }
    }
    return ev;
  }

  subscribe(fn: Listener): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  since(cursor: number, limit = 200): StoredEvent[] {
    const rows = this.db
      .prepare('SELECT id, ts, type, payload FROM events WHERE id > ? ORDER BY id LIMIT ?')
      .all(cursor, limit) as Array<{ id: number; ts: string; type: string; payload: string }>;
    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      type: r.type,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
    }));
  }

  latestCursor(): number {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM events').get() as
      | { id: number | null }
      | undefined;
    return row?.id ?? 0;
  }
}
