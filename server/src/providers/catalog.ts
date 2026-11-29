import type { Db } from '../db.js';
import { nowIso } from '../db.js';

interface Seed {
  id: string;
  name: string;
  endpoint: string;
  adapter: string;
  docs_url?: string;
  terms_url?: string;
  enabled?: number;
  notes?: string;
}

/**
 * Server-side seed catalog. Every entry starts as NEEDS_REVIEW — a provider
 * only enters the routing pool after a live anonymous probe succeeds
 * (POST /api/providers/verify). Discovery never activates anything.
 */
const SEEDS: Seed[] = [
  {
    id: 'pollinations',
    name: 'Pollinations (OpenAI-style)',
    endpoint: 'https://text.pollinations.ai',
    adapter: 'openai',
    docs_url: 'https://github.com/pollinations/pollinations',
    terms_url: 'https://pollinations.ai/terms',
    notes: 'Anonymous OpenAI-compatible route at text.pollinations.ai/v1.',
  },
  {
    id: 'pollinations-classic',
    name: 'Pollinations (classic GET)',
    endpoint: 'https://text.pollinations.ai',
    adapter: 'pollinations-get',
    docs_url: 'https://github.com/pollinations/pollinations',
    terms_url: 'https://pollinations.ai/terms',
    notes: 'Legacy GET /{prompt} route; prompt in path, no request body.',
  },
  {
    id: 'ai-horde',
    name: 'AI Horde',
    endpoint: 'https://oai.aihorde.net/v1',
    adapter: 'horde',
    docs_url: 'https://github.com/Haidra-Org/AI-Horde',
    terms_url: 'https://aihorde.net/terms',
    notes:
      'Anonymous crowd-sourced inference. Low priority without an account — queue delays expected. apikey 0000000000 is the provider-documented anonymous credential.',
  },
  {
    id: 'kilo',
    name: 'Kilo Gateway',
    endpoint: 'https://ai-gateway.kilo.ai/api/v1',
    adapter: 'openai',
    docs_url: 'https://github.com/cheaper-inference/OmniRoute',
    notes: 'Free gateway candidate — anonymous access must be proven by live probe.',
  },
  {
    id: 'kepler',
    name: 'Kepler · OVH',
    endpoint: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    adapter: 'openai',
    docs_url: 'https://www.ovhcloud.com/en/public-cloud/ai-endpoints/',
    notes: 'OVH AI Endpoints — anonymous access must be proven by live probe.',
  },
  {
    id: 'puter',
    name: 'Puter (browser-only)',
    endpoint: 'https://api.puter.com/v2',
    adapter: 'openai',
    enabled: 0,
    docs_url: 'https://github.com/HeyPuter/puter',
    notes:
      'Puter exposes AI through its browser SDK (js.puter.com) with session cookies — not usable from a headless server, so it stays out of the server pool (NEEDS_REVIEW, disabled).',
  },
];

/**
 * Global Tier-A catalog gate for an explicit model id: true only when the
 * id exists in the registry of a VERIFIED_TIER_A, enabled provider
 * (optionally pinned as "provider:model").
 */
export function isModelRoutable(db: Db, model: string): boolean {
  if (model.includes(':')) {
    const [pid, mid] = model.split(':', 2);
    const pinned = db
      .prepare(
        `SELECT pm.model_id FROM provider_models pm
         JOIN providers p ON p.id = pm.provider_id
         WHERE p.id = ? AND p.enabled = 1 AND p.eligibility = 'VERIFIED_TIER_A'`
      )
      .all(pid) as Array<{ model_id: string }>;
    // Verified provider with an empty registry accepts any pin (registry
    // unknown); a populated registry must contain the exact model.
    return pinned.length === 0 || pinned.some((r) => r.model_id === mid);
  }
  const row = db
    .prepare(
      `SELECT 1 AS n FROM provider_models pm
       JOIN providers p ON p.id = pm.provider_id
       WHERE pm.model_id = ? AND p.enabled = 1 AND p.eligibility = 'VERIFIED_TIER_A'
       LIMIT 1`
    )
    .get(model) as { n: number } | undefined;
  return row !== undefined;
}

export function seedCatalog(db: Db): void {
  const ts = nowIso();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO providers
      (id, name, endpoint, adapter, auth_required, signup_required, oauth_required,
       cookie_or_session_required, payment_required, terms_url, docs_url, enabled,
       eligibility, eligibility_reason, notes, created_at, updated_at)
     VALUES (?,?,?,?,0,0,0,0,0,?,?,?, 'NEEDS_REVIEW', 'awaiting live anonymous verification', ?, ?, ?)`
  );
  for (const s of SEEDS) {
    stmt.run(
      s.id,
      s.name,
      s.endpoint,
      s.adapter,
      s.terms_url ?? null,
      s.docs_url ?? null,
      s.enabled ?? 1,
      s.notes ?? null,
      ts,
      ts
    );
  }
}
