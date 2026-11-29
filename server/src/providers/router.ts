import type { Db } from '../db.js';
import { nowIso } from '../db.js';
import type { ServerConfig } from '../config.js';
import { isRoutable } from './eligibility.js';
import { isModelRoutable } from './catalog.js';
import { getAdapter } from './adapters.js';
import {
  ProviderError,
  type ChatMessage,
  type FallbackNote,
  type NormalizedChat,
  type ProviderRow,
  type RoutePolicy,
  type RouteResult,
} from './types.js';

export interface RouterDeps {
  db: Db;
  cfg: ServerConfig;
  /** Test seam: inject fake upstreams (never hits the network in tests). */
  fetchChat?: (
    provider: ProviderRow,
    req: { model: string; messages: ChatMessage[]; timeoutMs?: number }
  ) => Promise<NormalizedChat>;
  emit?: (type: string, payload: Record<string, unknown>) => void;
}

export interface RouteOptions {
  messages: ChatMessage[];
  policy?: RoutePolicy;
  model?: string;
  providerId?: string;
  agentId?: string;
  taskId?: string;
  requestId?: string;
}

const COOLDOWN_MS = {
  rate_limit: 45_000,
  auth: 15 * 60_000,
  unavailable: 30_000,
  timeout: 30_000,
  invalid: 60_000,
  policy: 15 * 60_000,
};

/**
 * Strict Tier-A router: only VERIFIED_TIER_A providers are ever selected.
 * No silent fallback to unverified/credentialed providers — if nothing
 * verified is available the caller gets an explicit NO_TIER_A_PROVIDER.
 */
export class TierARouter {
  private cooling = new Map<string, number>();

  constructor(private deps: RouterDeps) {}

  /** Reset in-memory cooldowns (tests). */
  resetCooldowns(): void {
    this.cooling.clear();
  }

  cooldownRemaining(providerId: string): number {
    return Math.max(0, (this.cooling.get(providerId) ?? 0) - Date.now());
  }

  private cool(providerId: string, ms: number): void {
    const until = Date.now() + ms;
    const prev = this.cooling.get(providerId) ?? 0;
    if (until > prev) this.cooling.set(providerId, until);
  }

  private warm(providerId: string): void {
    this.cooling.delete(providerId);
  }

  private recordHealth(providerId: string, ok: boolean, latencyMs?: number, error?: string): void {
    this.deps.db
      .prepare(
        'INSERT INTO provider_health(provider_id, ok, latency_ms, error, checked_at) VALUES (?,?,?,?,?)'
      )
      .run(providerId, ok ? 1 : 0, latencyMs ?? null, error ?? null, nowIso());
    // keep the sample table bounded
    this.deps.db.exec(
      `DELETE FROM provider_health WHERE id NOT IN (SELECT id FROM provider_health ORDER BY id DESC LIMIT 500)`
    );
  }

  private recordRoutingEvent(row: {
    requestId: string;
    agentId?: string;
    taskId?: string;
    policy: RoutePolicy;
    providerId?: string;
    model?: string;
    reason?: string;
    latencyMs?: number;
    outcome: string;
    fallbacks: FallbackNote[];
    error?: string;
  }): void {
    this.deps.db
      .prepare(
        `INSERT INTO routing_events(ts, request_id, agent_id, task_id, policy, selected_provider,
          selected_model, reason, latency_ms, outcome, fallbacks, error)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        nowIso(),
        row.requestId,
        row.agentId ?? null,
        row.taskId ?? null,
        row.policy,
        row.providerId ?? null,
        row.model ?? null,
        row.reason ?? null,
        row.latencyMs ?? null,
        row.outcome,
        JSON.stringify(row.fallbacks),
        row.error ?? null
      );
  }

  /** All rows, caller filters. */
  allProviders(): ProviderRow[] {
    return this.deps.db
      .prepare('SELECT * FROM providers ORDER BY name')
      .all() as unknown as ProviderRow[];
  }

  verifiedPool(): ProviderRow[] {
    return this.allProviders().filter(
      (p) => p.enabled === 1 && isRoutable(p.eligibility)
    );
  }

  private avgLatency(providerId: string): number | null {
    const row = this.deps.db
      .prepare(
        `SELECT AVG(latency_ms) AS avg FROM (
           SELECT latency_ms FROM provider_health
           WHERE provider_id = ? AND ok = 1 AND latency_ms IS NOT NULL
           ORDER BY id DESC LIMIT 10
         )`
      )
      .get(providerId) as { avg: number | null } | undefined;
    return row?.avg ?? null;
  }

  private lastSuccess(providerId: string): string | null {
    const row = this.deps.db
      .prepare(
        'SELECT last_success_at AS t FROM providers WHERE id = ?'
      )
      .get(providerId) as { t: string | null } | undefined;
    return row?.t ?? null;
  }

  /**
   * Pick ordered candidates for a policy. Throws:
   *  - NO_TIER_A_PROVIDER when the verified pool is empty
   *  - ELIGIBILITY_REJECTED when a manual pick targets an ineligible provider/model
   */
  select(policy: RoutePolicy, prefer?: { providerId?: string; model?: string }): ProviderRow[] {
    const all = this.allProviders();

    if (policy === 'manual') {
      const id = prefer?.providerId;
      if (!id) {
        throw new ProviderError('invalid', 'manual policy requires providerId');
      }
      const row = all.find((p) => p.id === id);
      if (!row) throw new ProviderError('invalid', `unknown provider: ${id}`);
      if (row.enabled !== 1 || !isRoutable(row.eligibility)) {
        throw new ProviderError(
          'policy',
          `provider ${id} is ${row.eligibility} — only VERIFIED_TIER_A providers can be routed`
        );
      }
      if (prefer?.model) {
        const models = this.deps.db
          .prepare('SELECT model_id FROM provider_models WHERE provider_id = ?')
          .all(id) as Array<{ model_id: string }>;
        if (models.length > 0 && !models.some((m) => m.model_id === prefer.model)) {
          throw new ProviderError(
            'policy',
            `model ${prefer.model} is not in the verified registry for ${id}`
          );
        }
      }
      return [row];
    }

    const pool = this.verifiedPool();
    if (pool.length === 0) {
      throw new ProviderError(
        'policy',
        'No verified Tier-A provider is currently available.'
      );
    }

    const scored = pool.map((p) => {
      const lat = this.avgLatency(p.id);
      const last = this.lastSuccess(p.id);
      return { p, lat, last };
    });

    if (policy === 'lowest_latency') {
      scored.sort((a, b) => (a.lat ?? 1e9) - (b.lat ?? 1e9));
    } else if (policy === 'anonymous_first') {
      // least-recently-successful first, then latency
      scored.sort((a, b) => {
        const la = a.last ?? '';
        const lb = b.last ?? '';
        if (la !== lb) return la < lb ? -1 : 1;
        return (a.lat ?? 1e9) - (b.lat ?? 1e9);
      });
    } else {
      // best_available / balanced: health (recent successes) then latency
      const okRatio = (id: string): number => {
        const row = this.deps.db
          .prepare(
            `SELECT SUM(ok) AS ok, COUNT(*) AS n FROM (
               SELECT ok FROM provider_health WHERE provider_id = ? ORDER BY id DESC LIMIT 10
             )`
          )
          .get(id) as { ok: number | null; n: number } | undefined;
        if (!row || row.n === 0) return 0.5;
        return (row.ok ?? 0) / row.n;
      };
      scored.sort((a, b) => {
        const d = okRatio(b.p.id) - okRatio(a.p.id);
        if (d !== 0) return d;
        return (a.lat ?? 1e9) - (b.lat ?? 1e9);
      });
    }
    return scored.map((s) => s.p);
  }

  async route(opts: RouteOptions): Promise<RouteResult> {
    const policy = opts.policy ?? 'anonymous_first';
    const requestId = opts.requestId ?? `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const fallbacks: FallbackNote[] = [];

    // Anti-tampering: an explicit model id must exist in the verified
    // Tier-A catalog BEFORE any pool selection (even an empty pool must
    // not mask a forged model id).
    if (opts.model && opts.model !== 'auto' && !isModelRoutable(this.deps.db, opts.model)) {
      const msg = `model '${opts.model}' is not in the verified Tier-A catalog`;
      this.recordRoutingEvent({
        requestId,
        agentId: opts.agentId,
        taskId: opts.taskId,
        policy,
        outcome: 'rejected',
        fallbacks,
        error: msg,
        reason: msg,
      });
      return {
        ok: false,
        code: 'INELIGIBLE_MODEL',
        message: msg,
        explanation: { policy, reason: msg, eligibility: 'NEEDS_REVIEW', fallbacks, attempts: 0 },
      };
    }

    let candidates: ProviderRow[];
    try {
      candidates = this.select(policy, { providerId: opts.providerId, model: opts.model });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = msg.includes('No verified Tier-A') ? 'NO_TIER_A_PROVIDER' : 'ELIGIBILITY_REJECTED';
      this.recordRoutingEvent({
        requestId,
        agentId: opts.agentId,
        taskId: opts.taskId,
        policy,
        outcome: 'rejected',
        fallbacks,
        error: msg,
        reason: msg,
      });
      return {
        ok: false,
        code,
        message: msg,
        explanation: { policy, reason: msg, eligibility: 'NEEDS_REVIEW', fallbacks, attempts: 0 },
      };
    }

    // Drop cooling candidates (still counted as skipped-with-reason).
    const attemptable: ProviderRow[] = [];
    for (const c of candidates) {
      const remaining = this.cooldownRemaining(c.id);
      if (remaining > 0) {
        fallbacks.push({ providerId: c.id, reason: `cooling down (${Math.ceil(remaining / 1000)}s)` });
      } else {
        attemptable.push(c);
      }
    }

    if (attemptable.length === 0) {
      const msg = 'No verified Tier-A provider is currently available (all cooling down).';
      this.recordRoutingEvent({
        requestId,
        agentId: opts.agentId,
        taskId: opts.taskId,
        policy,
        outcome: 'rejected',
        fallbacks,
        error: msg,
        reason: msg,
      });
      return {
        ok: false,
        code: 'NO_TIER_A_PROVIDER',
        message: msg,
        explanation: { policy, reason: msg, eligibility: 'VERIFIED_TIER_A', fallbacks, attempts: 0 },
      };
    }

    const maxAttempts = Math.min(4, attemptable.length);
    let attempts = 0;
    let lastError = '';

    for (const provider of attemptable.slice(0, maxAttempts)) {
      attempts += 1;
      const model =
        opts.model && opts.model !== 'auto'
          ? opts.model
          : (this.deps.db
              .prepare(
                'SELECT model_id FROM provider_models WHERE provider_id = ? ORDER BY last_seen_at DESC LIMIT 1'
              )
              .get(provider.id) as { model_id: string } | undefined)?.model_id ?? 'default';

      const started = Date.now();
      try {
        const result = await this.dispatch(provider, {
          model,
          messages: opts.messages,
        });
        const latencyMs = Date.now() - started;
        this.recordHealth(provider.id, true, latencyMs);
        this.warm(provider.id);
        this.deps.db
          .prepare('UPDATE providers SET last_success_at = ?, last_failure_reason = NULL, updated_at = ? WHERE id = ?')
          .run(nowIso(), nowIso(), provider.id);
        this.recordRoutingEvent({
          requestId,
          agentId: opts.agentId,
          taskId: opts.taskId,
          policy,
          providerId: provider.id,
          model: result.model,
          reason: `selected: ${policy}, ${attempts === 1 ? 'first healthy candidate' : `after ${attempts - 1} fallback(s)`}`,
          latencyMs,
          outcome: 'ok',
          fallbacks,
        });
        this.deps.emit?.('router.request_completed', {
          requestId,
          providerId: provider.id,
          model: result.model,
          latencyMs,
        });
        return {
          ok: true,
          providerId: provider.id,
          providerName: provider.name,
          model: result.model,
          content: result.content,
          usage: result.usage,
          latencyMs,
          explanation: {
            policy,
            reason: `selected: ${policy}, ${attempts === 1 ? 'first healthy candidate' : `after ${attempts - 1} fallback(s)`}`,
            eligibility: 'VERIFIED_TIER_A',
            fallbacks,
            attempts,
          },
        };
      } catch (err) {
        const latencyMs = Date.now() - started;
        const perr =
          err instanceof ProviderError
            ? err
            : new ProviderError('unavailable', err instanceof Error ? err.message : String(err));
        lastError = perr.message;
        this.recordHealth(provider.id, false, latencyMs, perr.message);
        const coolMs = COOLDOWN_MS[perr.kind] ?? 30_000;
        this.cool(provider.id, Math.max(coolMs, perr.retryAfterMs ?? 0));
        fallbacks.push({ providerId: provider.id, reason: perr.message });

        if (perr.kind === 'auth') {
          // Drift: a verified provider that now demands credentials loses its status.
          this.deps.db
            .prepare(
              `UPDATE providers SET eligibility = 'NEEDS_REVIEW',
                 eligibility_reason = 'started requiring credentials',
                 last_failure_reason = ?, updated_at = ? WHERE id = ? AND eligibility = 'VERIFIED_TIER_A'`
            )
            .run(perr.message, nowIso(), provider.id);
          this.deps.emit?.('provider.disqualified', {
            providerId: provider.id,
            reason: 'started requiring credentials',
          });
        }
        this.deps.emit?.('router.fallback', {
          requestId,
          providerId: provider.id,
          reason: perr.message,
        });
      }
    }

    const msg = `All ${attempts} verified provider attempt(s) failed: ${lastError}`;
    this.recordRoutingEvent({
      requestId,
      agentId: opts.agentId,
      taskId: opts.taskId,
      policy,
      outcome: 'failed',
      fallbacks,
      error: lastError,
      reason: msg,
    });
    return {
      ok: false,
      code: 'UPSTREAM_FAILED',
      message: msg,
      explanation: {
        policy,
        reason: msg,
        eligibility: 'VERIFIED_TIER_A',
        fallbacks,
        attempts,
      },
    };
  }

  private dispatch(
    provider: ProviderRow,
    req: { model: string; messages: ChatMessage[]; timeoutMs?: number }
  ): Promise<NormalizedChat> {
    if (this.deps.fetchChat) return this.deps.fetchChat(provider, req);
    return getAdapter(provider.adapter).chat(
      {
        endpoint: provider.endpoint,
        model: req.model,
        messages: req.messages,
        timeoutMs: req.timeoutMs,
      },
      this.deps.cfg
    );
  }
}
