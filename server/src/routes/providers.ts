import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { parseBody } from '../http.js';
import { verifyProvider, verifyAll, refreshVerified } from '../providers/verify.js';
import { discoverFromRepo } from '../providers/discovery.js';
import type { ProviderRow } from '../providers/types.js';

export function registerProviderRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/providers', async () => {
    const rows = ctx.db.prepare('SELECT * FROM providers ORDER BY name').all() as unknown as ProviderRow[];
    const models = ctx.db
      .prepare('SELECT provider_id, COUNT(*) AS n FROM provider_models GROUP BY provider_id')
      .all() as Array<{ provider_id: string; n: number }>;
    const modelCount = Object.fromEntries(models.map((m) => [m.provider_id, m.n]));
    return {
      providers: rows.map((p) => ({
        ...p,
        modelCount: modelCount[p.id] ?? 0,
        routable: p.enabled === 1 && p.eligibility === 'VERIFIED_TIER_A',
        cooldownRemainingMs: ctx.router.cooldownRemaining(p.id),
      })),
      counts: countBy(rows),
    };
  });

  app.get('/providers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const row = ctx.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
    if (!row) return notFound(`provider not found: ${id}`);
    const models = ctx.db
      .prepare('SELECT * FROM provider_models WHERE provider_id = ? ORDER BY model_id')
      .all(id);
    const evidence = ctx.db
      .prepare('SELECT * FROM eligibility_evidence WHERE provider_id = ? ORDER BY id DESC LIMIT 20')
      .all(id);
    const health = ctx.db
      .prepare('SELECT ok, latency_ms, error, checked_at FROM provider_health WHERE provider_id = ? ORDER BY id DESC LIMIT 10')
      .all(id);
    return {
      provider: row,
      routable: row.enabled === 1 && row.eligibility === 'VERIFIED_TIER_A',
      cooldownRemainingMs: ctx.router.cooldownRemaining(id),
      models,
      evidence,
      health,
    };
  });

  app.get('/providers/:id/models', async (req) => {
    const { id } = req.params as { id: string };
    const row = ctx.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
    if (!row) return notFound(`provider not found: ${id}`);
    const models = ctx.db
      .prepare('SELECT * FROM provider_models WHERE provider_id = ? ORDER BY model_id')
      .all(id);
    return { providerId: id, eligibility: row.eligibility, models };
  });

  app.get('/providers/health', async () => {
    const rows = ctx.db.prepare('SELECT * FROM providers ORDER BY name').all() as unknown as ProviderRow[];
    return {
      providers: rows.map((p) => {
        const avg = ctx.db
          .prepare(
            `SELECT AVG(latency_ms) AS avg FROM (
               SELECT latency_ms FROM provider_health WHERE provider_id = ? AND ok = 1
               ORDER BY id DESC LIMIT 10
             )`
          )
          .get(p.id) as { avg: number | null };
        return {
          id: p.id,
          name: p.name,
          eligibility: p.eligibility,
          enabled: p.enabled,
          lastCheckedAt: p.last_checked_at,
          lastSuccessAt: p.last_success_at,
          lastFailureReason: p.last_failure_reason,
          avgLatencyMs: avg.avg ?? null,
          cooldownRemainingMs: ctx.router.cooldownRemaining(p.id),
          docsUrl: p.docs_url,
          termsUrl: p.terms_url,
        };
      }),
    };
  });

  app.get('/providers/evidence', async () => {
    const evidence = ctx.db
      .prepare('SELECT * FROM eligibility_evidence ORDER BY id DESC LIMIT 200')
      .all();
    const candidates = ctx.db
      .prepare('SELECT * FROM discovery_candidates ORDER BY id DESC LIMIT 200')
      .all();
    return { evidence, discoveryCandidates: candidates };
  });

  // Live verification — operator-triggered only, never automatic.
  app.post('/providers/verify', async (req) => {
    const body = parseBody(
      z.object({ id: z.string().min(1).optional() }),
      req.body ?? {}
    );
    const emit = (type: string, payload: Record<string, unknown>) => ctx.hub.publish(type, payload);
    if (body.id) {
      const result = await verifyProvider(ctx.db, ctx.cfg, body.id, emit);
      return { results: [result] };
    }
    const results = await verifyAll(ctx.db, ctx.cfg, emit);
    return { results };
  });

  app.post('/providers/refresh', async () => {
    const results = await refreshVerified(
      ctx.db,
      ctx.cfg,
      (type, payload) => ctx.hub.publish(type, payload)
    );
    return { results };
  });

  // Repository discovery → NEEDS_REVIEW candidates only (never activates).
  app.post('/providers/discover', async (req) => {
    const body = parseBody(z.object({ repo: z.string().min(3).max(120) }), req.body);
    const result = await discoverFromRepo(ctx.db, ctx.cfg, body.repo);
    ctx.hub.publish('provider.discovered', { repo: body.repo, added: result.added });
    return result;
  });

  app.patch('/providers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = parseBody(z.object({ enabled: z.boolean() }), req.body);
    const row = ctx.db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
    if (!row) return notFound(`provider not found: ${id}`);
    // Enabling never bypasses eligibility — the router gate is independent.
    ctx.db
      .prepare('UPDATE providers SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(body.enabled ? 1 : 0, new Date().toISOString(), id);
    ctx.hub.publish('provider.updated', { providerId: id, enabled: body.enabled });
    return { id, enabled: body.enabled, eligibility: (row as unknown as ProviderRow).eligibility };
  });
}

function countBy(rows: ProviderRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.eligibility] = (out[r.eligibility] ?? 0) + 1;
  return out;
}

function notFound(message: string) {
  const err = new Error(message) as Error & { code?: string };
  err.code = 'NOT_FOUND';
  throw err;
}
