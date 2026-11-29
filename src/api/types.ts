/** DTOs mirroring the HIVE server API (server/src is the source of truth). */

export interface ServerStatus {
  ok: boolean;
  version: string;
  serverTime: string;
  agents: Record<string, number>;
  tasks: Record<string, number>;
  providers: Record<string, number>;
  verifiedTierA: number;
  eventCursor: number;
  shellEnabled: boolean;
}

export interface ServerAgent {
  id: string;
  name: string;
  role: string;
  engine: string;
  model: string;
  status: string;
  capabilities: string[] | string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ServerTask {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: number;
  assigned_to: string | null;
  created_by: string;
  result: string | null;
  approval_required: number;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ServerMemory {
  id: string;
  scope: string;
  title: string;
  body: string;
  author: string | null;
  tags: string;
  updated_at: string;
}

export interface ServerProvider {
  id: string;
  name: string;
  endpoint: string;
  adapter: string;
  eligibility: string;
  eligibility_reason: string | null;
  enabled: number;
  docs_url: string | null;
  terms_url: string | null;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_failure_reason: string | null;
  notes: string | null;
  modelCount: number;
  routable: boolean;
  cooldownRemainingMs: number;
}

export interface ProviderHealthRow {
  id: string;
  name: string;
  eligibility: string;
  enabled: number;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureReason: string | null;
  avgLatencyMs: number | null;
  cooldownRemainingMs: number;
  docsUrl: string | null;
  termsUrl: string | null;
}

export interface DiscoveryCandidate {
  id: number;
  provider_name: string;
  endpoint: string | null;
  source_repo: string;
  source_section: string | null;
  discovered_at: string;
  status: string;
  notes: string | null;
}

export interface EligibilityEvidence {
  id: number;
  provider_id: string;
  eligibility_status: string;
  verification_method: string | null;
  evidence_url: string | null;
  terms_url: string | null;
  last_checked_at: string | null;
  last_failure_reason: string | null;
  confidence: string | null;
  notes: string | null;
}

export interface RouteEvent {
  id: number;
  ts: string;
  policy: string;
  selected_provider: string | null;
  selected_model: string | null;
  reason: string | null;
  latency_ms: number | null;
  outcome: string;
  fallbacks: string;
  error: string | null;
}

export interface ServerEvent {
  id: number;
  ts: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface RunOutcome {
  status: 'completed' | 'failed' | 'blocked' | 'waiting' | 'cancelled' | 'no_task';
  reason: string;
  taskId?: string;
  steps: number;
  route?: { providerId: string; model: string; latencyMs: number };
}

export interface ChatResponse {
  provider: string;
  model: string;
  choices: Array<{ message: { content: string } }>;
  usage?: { promptTokens?: number; completionTokens?: number };
  hive: { latencyMs: number; explanation: { policy: string; reason: string; fallbacks: Array<{ providerId: string; reason: string }> } };
}
