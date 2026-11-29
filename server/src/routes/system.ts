import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/health', async () => ({ ok: true, name: 'hive-server', version: HIVE_VERSION }));

  app.get('/ready', async () => {
    const row = ctx.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    const fs = await import('node:fs');
    fs.existsSync(ctx.root);
    return { ok: row.n > 0, migrations: row.n, workspace: ctx.root };
  });
}

/** Registered inside the authenticated /api scope. */
export function registerStatusRoute(app: FastifyInstance, ctx: AppContext): void {
  app.get('/status', async () => {
    const agents = ctx.db.prepare('SELECT status, COUNT(*) AS n FROM agents GROUP BY status').all() as Array<{
      status: string;
      n: number;
    }>;
    const tasks = ctx.db.prepare('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all() as Array<{
      status: string;
      n: number;
    }>;
    const prov = ctx.db
      .prepare('SELECT eligibility, COUNT(*) AS n FROM providers GROUP BY eligibility')
      .all() as Array<{ eligibility: string; n: number }>;
    return {
      ok: true,
      version: HIVE_VERSION,
      serverTime: new Date().toISOString(),
      agents: Object.fromEntries(agents.map((a) => [a.status, a.n])),
      tasks: Object.fromEntries(tasks.map((t) => [t.status, t.n])),
      providers: Object.fromEntries(prov.map((p) => [p.eligibility, p.n])),
      verifiedTierA: prov.find((p) => p.eligibility === 'VERIFIED_TIER_A')?.n ?? 0,
      eventCursor: ctx.hub.latestCursor(),
      shellEnabled: ctx.cfg.enableShell,
    };
  });
}

import pkg from '../../../package.json' with { type: 'json' };
export const HIVE_VERSION: string = pkg.version;
