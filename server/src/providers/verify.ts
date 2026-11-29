import type { Db } from '../db.js';
import { nowIso } from '../db.js';
import type { ServerConfig } from '../config.js';
import { evaluateEligibility } from './eligibility.js';
import { getAdapter } from './adapters.js';
import { ProviderError, type EligibilityState, type ProviderRow } from './types.js';

export interface VerifyResult {
  providerId: string;
  state: EligibilityState;
  reason: string;
  latencyMs?: number;
  model?: string;
}

function recordEvidence(
  db: Db,
  row: ProviderRow,
  state: EligibilityState,
  fields: {
    method?: string;
    evidenceUrl?: string;
    successAt?: string;
    failureReason?: string;
    confidence?: string;
    notes?: string;
  }
): void {
  db.prepare(
    `INSERT INTO eligibility_evidence(
       provider_id, model_id, eligibility_status, auth_required, signup_required, oauth_required,
       cookie_or_session_required, payment_required, verification_method, evidence_url, terms_url,
       last_checked_at, last_success_at, last_failure_reason, rate_limit_summary, confidence, notes, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    row.id,
    null,
    state,
    row.auth_required,
    row.signup_required,
    row.oauth_required,
    row.cookie_or_session_required,
    row.payment_required,
    fields.method ?? null,
    fields.evidenceUrl ?? null,
    row.terms_url,
    nowIso(),
    fields.successAt ?? null,
    fields.failureReason ?? null,
    row.rate_limit_summary,
    fields.confidence ?? null,
    fields.notes ?? null,
    nowIso()
  );
}

function applyState(
  db: Db,
  row: ProviderRow,
  state: EligibilityState,
  reason: string,
  fields: Parameters<typeof recordEvidence>[3] = {}
): void {
  const ts = nowIso();
  db.prepare(
    `UPDATE providers SET eligibility = ?, eligibility_reason = ?, verification_method = ?,
       evidence_url = ?, confidence = ?, last_checked_at = ?, last_success_at = ?,
       last_failure_reason = ?, updated_at = ? WHERE id = ?`
  ).run(
    state,
    reason,
    fields.method ?? null,
    fields.evidenceUrl ?? null,
    fields.confidence ?? null,
    ts,
    fields.successAt ?? null,
    fields.failureReason ?? null,
    ts,
    row.id
  );
  recordEvidence(db, row, state, { ...fields, notes: reason });
}

/**
 * Live anonymous probe — the ONLY way a provider becomes VERIFIED_TIER_A.
 * Operator-triggered (never automatic): one tiny inference request with no
 * credentials of any kind.
 */
export async function verifyProvider(
  db: Db,
  cfg: ServerConfig,
  providerId: string,
  emit?: (type: string, payload: Record<string, unknown>) => void
): Promise<VerifyResult> {
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
    | ProviderRow
    | undefined;
  if (!row) throw new Error(`unknown provider: ${providerId}`);

  const adapter = getAdapter(row.adapter);
  const timeoutMs = row.id === 'ai-horde' ? 45_000 : 20_000;
  const started = Date.now();
  try {
    const res = await adapter.chat(
      {
        endpoint: row.endpoint,
        model: 'any',
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
        timeoutMs,
        maxTokens: 8,
      },
      cfg
    );
    const latencyMs = Date.now() - started;
    const { state, reason } = evaluateEligibility({ liveAnonymousOk: true });
    applyState(db, row, state, reason, {
      method: 'live-anonymous-probe',
      evidenceUrl: row.endpoint,
      successAt: nowIso(),
      confidence: 'high',
      notes: `probe ok in ${latencyMs}ms; model=${res.model}`,
    });
    if (res.model && res.model !== 'unknown') {
      db.prepare(
        `INSERT OR REPLACE INTO provider_models(provider_id, model_id, display_name, last_seen_at)
         VALUES (?,?,?,?)`
      ).run(row.id, res.model, res.model, nowIso());
    }
    db.prepare('UPDATE providers SET last_success_at = ? WHERE id = ?').run(nowIso(), row.id);
    emit?.('provider.verified', { providerId: row.id, model: res.model, latencyMs });
    return { providerId: row.id, state, reason, latencyMs, model: res.model };
  } catch (err) {
    const perr = err instanceof ProviderError ? err : null;
    const authish = perr?.kind === 'auth';
    const { state, reason } = evaluateEligibility({
      liveAnonymousOk: authish ? null : false,
      authRequired: authish,
    });
    const failure = perr ? `${perr.kind}: ${perr.message}` : String(err);
    applyState(db, row, state, reason, {
      method: 'live-anonymous-probe',
      failureReason: failure,
      confidence: authish ? 'high' : 'low',
      notes: failure,
    });
    emit?.('provider.disqualified', { providerId: row.id, reason: failure });
    return { providerId: row.id, state, reason: failure };
  }
}

export async function verifyAll(
  db: Db,
  cfg: ServerConfig,
  emit?: (type: string, payload: Record<string, unknown>) => void
): Promise<VerifyResult[]> {
  const rows = db.prepare('SELECT * FROM providers WHERE enabled = 1').all() as unknown as ProviderRow[];
  const out: VerifyResult[] = [];
  for (const r of rows) out.push(await verifyProvider(db, cfg, r.id, emit));
  return out;
}

/** Lightweight health re-check for already-verified providers (re-probe). */
export async function refreshVerified(
  db: Db,
  cfg: ServerConfig,
  emit?: (type: string, payload: Record<string, unknown>) => void
): Promise<VerifyResult[]> {
  const rows = db
    .prepare("SELECT * FROM providers WHERE enabled = 1 AND eligibility = 'VERIFIED_TIER_A'")
    .all() as unknown as ProviderRow[];
  const out: VerifyResult[] = [];
  for (const r of rows) out.push(await verifyProvider(db, cfg, r.id, emit));
  return out;
}
