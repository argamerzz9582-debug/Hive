import type {
  ChatResponse,
  DiscoveryCandidate,
  EligibilityEvidence,
  ProviderHealthRow,
  RouteEvent,
  RunOutcome,
  ServerAgent,
  ServerEvent,
  ServerMemory,
  ServerProvider,
  ServerStatus,
  ServerTask,
} from './types';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Thin typed client for the self-hosted HIVE server (bearer token auth). */
export class HiveClient {
  constructor(
    readonly baseUrl: string,
    readonly token: string
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new ApiError(0, 'NETWORK', `cannot reach server: ${(err as Error).message}`);
    }
    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      /* non-JSON */
    }
    if (!res.ok) {
      const e = (data as { error?: { code?: string; message?: string } })?.error;
      throw new ApiError(res.status, e?.code ?? 'HTTP_ERROR', e?.message ?? `HTTP ${res.status}`);
    }
    return data as T;
  }

  status(): Promise<ServerStatus> {
    return this.req('GET', '/api/status');
  }
  providers(): Promise<{ providers: ServerProvider[]; counts: Record<string, number> }> {
    return this.req('GET', '/api/providers');
  }
  providerHealth(): Promise<{ providers: ProviderHealthRow[] }> {
    return this.req('GET', '/api/providers/health');
  }
  providerEvidence(): Promise<{ evidence: EligibilityEvidence[]; discoveryCandidates: DiscoveryCandidate[] }> {
    return this.req('GET', '/api/providers/evidence');
  }
  verifyProviders(id?: string): Promise<{ results: Array<{ providerId: string; state: string; reason: string; latencyMs?: number }> }> {
    return this.req('POST', '/api/providers/verify', id ? { id } : {});
  }
  refreshProviders(): Promise<{ results: unknown[] }> {
    return this.req('POST', '/api/providers/refresh', {});
  }
  discover(repo: string): Promise<{ added: number; candidates: Array<{ endpoint: string }> }> {
    return this.req('POST', '/api/providers/discover', { repo });
  }
  routerStatus(): Promise<{ policy: string; pool: Array<{ id: string; name: string; cooldownRemainingMs: number }>; recent: RouteEvent[] }> {
    return this.req('GET', '/api/router/status');
  }
  chat(body: { messages: Array<{ role: string; content: string }>; model?: string; policy?: string }): Promise<ChatResponse> {
    return this.req('POST', '/api/chat/completions', body);
  }
  agents(): Promise<{ agents: ServerAgent[] }> {
    return this.req('GET', '/api/agents');
  }
  createAgent(body: { name: string; role: string; engine?: string; model?: string; capabilities?: string[] }): Promise<{ agent: ServerAgent }> {
    return this.req('POST', '/api/agents', body);
  }
  patchAgent(id: string, patch: { name?: string; model?: string }): Promise<{ agent: ServerAgent }> {
    return this.req('PATCH', `/api/agents/${id}`, patch);
  }
  stopAgent(id: string): Promise<{ agent: ServerAgent }> {
    return this.req('POST', `/api/agents/${id}/stop`, {});
  }
  startAgent(id: string): Promise<{ agent: ServerAgent }> {
    return this.req('POST', `/api/agents/${id}/start`, {});
  }
  runAgent(id: string, body: { message?: string; taskId?: string }): Promise<{ outcome: RunOutcome }> {
    return this.req('POST', `/api/agents/${id}/run`, body);
  }
  tasks(): Promise<{ tasks: ServerTask[] }> {
    return this.req('GET', '/api/tasks');
  }
  createTask(body: { title: string; description?: string; priority?: number; assignedTo?: string }): Promise<{ task: ServerTask }> {
    return this.req('POST', '/api/tasks', body);
  }
  patchTask(id: string, patch: { status?: string; expectedVersion?: number; assignedTo?: string | null; result?: string }): Promise<{ task: ServerTask }> {
    return this.req('PATCH', `/api/tasks/${id}`, patch);
  }
  approveTask(id: string): Promise<{ approved: boolean }> {
    return this.req('POST', `/api/tasks/${id}/approve`, {});
  }
  memory(q?: string): Promise<{ entries: ServerMemory[] }> {
    return this.req('GET', `/api/memory${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  }
  addMemory(body: { title: string; body: string; tags?: string[] }): Promise<{ entry: ServerMemory }> {
    return this.req('POST', '/api/memory', body);
  }
  events(cursor: number): Promise<{ events: ServerEvent[]; cursor: number }> {
    return this.req('GET', `/api/events?cursor=${cursor}&limit=200`);
  }
  submitGoal(goal: string): Promise<{ tasks: ServerTask[]; unassigned: string[] }> {
    return this.req('POST', '/api/michael/goal', { goal });
  }
  schedule(): Promise<{ schedules: unknown[] }> {
    return this.req('GET', '/api/schedules');
  }
}
