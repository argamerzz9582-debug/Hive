/** Shared provider/Tier-A types (server-side). */

export type EligibilityState =
  | 'VERIFIED_TIER_A'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'NEEDS_REVIEW'
  | 'DISQUALIFIED'
  | 'POLICY_RESTRICTED';

export interface EvidenceFlags {
  authRequired?: boolean;
  signupRequired?: boolean;
  oauthRequired?: boolean;
  cookieOrSessionRequired?: boolean;
  paymentRequired?: boolean;
  termsRestrictive?: boolean;
  /** true = an actual anonymous inference request succeeded. */
  liveAnonymousOk?: boolean | null;
}

export interface ProviderRow {
  id: string;
  name: string;
  endpoint: string;
  adapter: string;
  auth_required: number;
  signup_required: number;
  oauth_required: number;
  cookie_or_session_required: number;
  payment_required: number;
  terms_url: string | null;
  docs_url: string | null;
  enabled: number;
  eligibility: EligibilityState;
  eligibility_reason: string | null;
  verification_method: string | null;
  evidence_url: string | null;
  confidence: string | null;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_failure_reason: string | null;
  rate_limit_summary: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface NormalizedChat {
  content: string;
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  finishReason?: string;
}

export type ProviderErrorKind =
  | 'rate_limit'
  | 'auth'
  | 'unavailable'
  | 'invalid'
  | 'timeout'
  | 'policy';

export class ProviderError extends Error {
  kind: ProviderErrorKind;
  status?: number;
  retryAfterMs?: number;
  constructor(kind: ProviderErrorKind, message: string, opts: { status?: number; retryAfterMs?: number } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export type RoutePolicy =
  | 'anonymous_first'
  | 'best_available'
  | 'lowest_latency'
  | 'balanced'
  | 'manual';

export const ROUTE_POLICIES: RoutePolicy[] = [
  'anonymous_first',
  'best_available',
  'lowest_latency',
  'balanced',
  'manual',
];

export interface FallbackNote {
  providerId: string;
  reason: string;
}

export interface RouteExplanation {
  policy: RoutePolicy;
  reason: string;
  eligibility: EligibilityState;
  fallbacks: FallbackNote[];
  attempts: number;
}

export type RouteResult =
  | {
      ok: true;
      providerId: string;
      providerName: string;
      model: string;
      content: string;
      usage?: { promptTokens?: number; completionTokens?: number };
      latencyMs: number;
      explanation: RouteExplanation;
    }
  | {
      ok: false;
      code: 'NO_TIER_A_PROVIDER' | 'UPSTREAM_FAILED' | 'ELIGIBILITY_REJECTED' | 'INELIGIBLE_MODEL';
      message: string;
      explanation: RouteExplanation;
    };
