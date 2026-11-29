import { HiveClient, ApiError } from './client';
import { Realtime, type RtStatus } from './realtime';
import { useStore, type Agent, type Task, type MemoryEntry, type StatusKind } from '@/store/store';
import type { ServerAgent, ServerEvent, ServerMemory, ServerTask } from './types';
import { OFFICE_CAST } from '@/scene/office/castRoster';
import type { OfficeCharacterName } from '@/scene/office/castRoster';

let client: HiveClient | null = null;
let rt: Realtime | null = null;

export function getClient(): HiveClient | null {
  return client;
}
export function isOnline(): boolean {
  return client !== null;
}

/* ── mapping ─────────────────────────────────────────────────────────── */

function mapStatus(s: string): StatusKind {
  switch (s) {
    case 'working':
      return 'working';
    case 'waiting':
      return 'waiting';
    case 'blocked':
    case 'failed':
      return 'blocked';
    case 'completed':
      return 'success';
    case 'starting':
      return 'thinking';
    default:
      return 'idle';
  }
}

function characterFor(id: string): OfficeCharacterName {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const names = OFFICE_CAST.map((c) => c.name);
  return names[h % names.length] as OfficeCharacterName;
}

export function mapServerAgent(a: ServerAgent, seat: number): Agent {
  const caps = typeof a.capabilities === 'string' ? (JSON.parse(a.capabilities || '[]') as string[]) : a.capabilities;
  void caps;
  return {
    id: a.id,
    name: a.name,
    role: a.role,
    engine: a.engine,
    model: a.model,
    character: characterFor(a.id),
    status: mapStatus(a.status),
    action:
      a.status === 'working'
        ? 'running a turn'
        : a.status === 'stopped'
          ? 'clocked out'
          : a.status === 'waiting'
            ? 'waiting for a provider'
            : 'settling in',
    station: a.status === 'working' ? 'terminal' : 'desk',
    tokens: 0, // real usage only — never fabricated
    seat,
    terminal: [
      { id: 1, text: `$ ${a.engine} --resume`, kind: 'cmd' as const, ts: Date.now() },
      {
        id: 2,
        text: `● ${a.name} clocked in as ${a.role.toLowerCase()} (server).`,
        kind: 'sys' as const,
        ts: Date.now(),
      },
    ],
    createdAt: Date.parse(a.created_at) || Date.now(),
  };
}

function mapServerTask(t: ServerTask, agentNameById: Map<string, string>): Task {
  const status =
    t.status === 'done'
      ? 'done'
      : t.status === 'doing' || t.status === 'review'
        ? 'doing'
        : t.status === 'blocked' || t.status === 'failed'
          ? 'blocked'
          : 'todo';
  return {
    id: t.id,
    title: t.title,
    description: t.description ?? undefined,
    assignee: t.assigned_to ? agentNameById.get(t.assigned_to) : undefined,
    status,
    priority: t.priority,
    createdAt: t.created_at,
  };
}

function mapServerMemory(m: ServerMemory): MemoryEntry {
  let tags: string[] = [];
  try {
    const v = JSON.parse(m.tags);
    if (Array.isArray(v)) tags = v.filter((x) => typeof x === 'string');
  } catch {
    /* default */
  }
  return {
    id: m.id,
    title: m.title,
    body: m.body,
    tags,
    agent: m.author ?? 'hive',
    updatedAt: Date.parse(m.updated_at) || Date.now(),
  };
}

/* ── event application ───────────────────────────────────────────────── */

function applyEvent(ev: ServerEvent): void {
  const s = useStore.getState();
  const p = ev.payload as Record<string, string | number | undefined>;
  switch (ev.type) {
    case 'agent.created': {
      if (typeof p.agentId === 'string' && !s.agents.find((a) => a.id === p.agentId)) {
        // Full pull on next sync; add a stub from the event if we can.
        void client?.agents().then((r) => pullAgents(r.agents)).catch(() => undefined);
      }
      break;
    }
    case 'agent.step': {
      if (typeof p.agentId === 'string' && typeof p.line === 'string') {
        const kind = p.line.startsWith('TOOL') ? 'out' : 'out';
        s.pushLine(p.agentId, { text: p.line, kind });
        s.patchAgent(p.agentId, {
          status: 'working',
          action: typeof p.step === 'number' ? `step ${p.step}` : 'working',
        });
      }
      break;
    }
    case 'agent.updated':
    case 'agent.stopped':
    case 'agent.failed': {
      if (typeof p.agentId === 'string') {
        void client
          ?.agents()
          .then((r) => pullAgents(r.agents))
          .catch(() => undefined);
        if (ev.type === 'agent.failed' && typeof p.error === 'string') {
          s.pushLine(p.agentId, { text: `! ${p.error}`, kind: 'err' });
        }
      }
      break;
    }
    case 'task.created': {
      void client
        ?.tasks()
        .then((r) => pullTasks(r.tasks))
        .catch(() => undefined);
      if (typeof p.title === 'string') s.logActivity(`New task: ${p.title}`, 'task');
      break;
    }
    case 'task.updated':
    case 'task.assigned':
    case 'task.completed':
    case 'task.blocked':
    case 'task.approved': {
      void client
        ?.tasks()
        .then((r) => pullTasks(r.tasks))
        .catch(() => undefined);
      break;
    }
    case 'memory.created': {
      void client
        ?.memory()
        .then((r) => pullMemory(r.entries))
        .catch(() => undefined);
      break;
    }
    case 'provider.verified':
    case 'provider.disqualified':
    case 'provider.discovered':
    case 'provider.updated': {
      window.dispatchEvent(new CustomEvent('hive:providers-changed'));
      s.logActivity(`Provider event: ${ev.type.replace('provider.', '')} (${String(p.providerId ?? p.repo ?? '')})`, 'system');
      break;
    }
    case 'schedule.executed':
    case 'webhook.received':
    case 'git.committed': {
      s.logActivity(`${ev.type.replace('.', ' ')}${p.taskId ? ` → ${String(p.taskId)}` : ''}`, 'system');
      break;
    }
    case 'router.fallback':
    case 'router.request_completed': {
      if (ev.type === 'router.fallback') {
        s.logActivity(`Router fallback: ${String(p.providerId)} (${String(p.reason ?? '')})`, 'system');
      }
      break;
    }
    default:
      break;
  }
}

function pullAgents(agents: ServerAgent[]): void {
  const s = useStore.getState();
  const byId = new Map(s.agents.map((a) => [a.id, a]));
  const mapped = agents.map((a, i) => {
    const existing = byId.get(a.id);
    const base = mapServerAgent(a, existing?.seat ?? i % 8);
    // Preserve locally accumulated terminal lines.
    return existing ? { ...base, terminal: existing.terminal, tokens: existing.tokens } : base;
  });
  // Keep local-only agents (offline hires) alongside server agents.
  const serverIds = new Set(agents.map((a) => a.id));
  const localOnly = s.agents.filter((a) => !serverIds.has(a.id));
  useStore.setState({ agents: [...mapped, ...localOnly] });
}

function pullTasks(tasks: ServerTask[]): void {
  const s = useStore.getState();
  const nameById = new Map(s.agents.map((a) => [a.id, a.name]));
  const mapped = tasks.map((t) => mapServerTask(t, nameById));
  const localOnly = s.tasks.filter((t) => !t.id.startsWith('task_') && !mapped.some((m) => m.id === t.id));
  // Server ids are `task_…` — keep purely local ones from offline mode.
  const serverIds = new Set(tasks.map((t) => t.id));
  const keep = s.tasks.filter((t) => !serverIds.has(t.id) && !t.id.startsWith('task_'));
  void localOnly;
  useStore.setState({ tasks: [...mapped, ...keep] });
}

function pullMemory(entries: ServerMemory[]): void {
  const mapped = entries.map(mapServerMemory);
  const s = useStore.getState();
  const keep = s.memory.filter((m) => !m.id.startsWith('mem_'));
  useStore.setState({ memory: [...mapped, ...keep] });
}

/* ── remote hooks (registered while connected) ───────────────────────── */

export function registerRemoteHooks(): void {
  const remote = (useStore.getState() as unknown as { remote: Record<string, unknown> }).remote;
  remote.hire = async (
    a: Omit<Agent, 'id' | 'createdAt' | 'tokens' | 'terminal' | 'status' | 'action' | 'station'>,
    idOverride?: string
  ): Promise<string> => {
    void idOverride;
    // Local engine labels (claude-sonnet-4.5 …) are not server catalog ids —
    // connected mode pins only verified free: ids, otherwise 'auto'.
    const model = a.model.startsWith('free:') ? a.model.slice('free:'.length) : 'auto';
    const res = await client!.createAgent({
      name: a.name,
      role: a.role,
      engine: a.engine,
      model,
    });
    return res.agent.id;
  };
  remote.createTask = (t: { title: string; description?: string; priority: number; assignee?: string }): void => {
    const agentId = useStore.getState().agents.find((x) => x.name === t.assignee)?.id;
    void client!
      .createTask({ title: t.title, description: t.description, priority: t.priority, assignedTo: agentId })
      .then(() => client!.tasks().then((r) => pullTasks(r.tasks)))
      .catch((err) => useStore.getState().toast(apiMsg(err), 'warn'));
  };
  remote.patchTask = (id: string, patch: Partial<Task>): void => {
    const current = useStore.getState().tasks.find((t) => t.id === id);
    if (!current) return;
    const body: Record<string, unknown> = {};
    if (patch.status) {
      body.status = patch.status === 'done' ? 'done' : patch.status === 'blocked' ? 'blocked' : patch.status === 'doing' ? 'doing' : 'todo';
    }
    if (patch.assignee !== undefined) {
      body.assignedTo = patch.assignee
        ? (useStore.getState().agents.find((x) => x.name === patch.assignee)?.id ?? null)
        : null;
    }
    if (Object.keys(body).length === 0) return;
    void client!
      .patchTask(id, body as { status?: string })
      .then(() => client!.tasks().then((r) => pullTasks(r.tasks)))
      .catch((err) => useStore.getState().toast(apiMsg(err), 'warn'));
  };
  remote.patchAgent = (id: string, patch: Partial<Agent>): void => {
    if (patch.model) {
      const model = patch.model === 'auto-free' ? 'auto' : patch.model.replace(/^free:/, '');
      void client!.patchAgent(id, { model }).catch((err) => useStore.getState().toast(apiMsg(err), 'warn'));
    }
  };
  remote.addMemory = (m: { title: string; body: string; tags: string[] }): void => {
    void client!
      .addMemory({ title: m.title, body: m.body, tags: m.tags })
      .then(() => client!.memory().then((r) => pullMemory(r.entries)))
      .catch((err) => useStore.getState().toast(apiMsg(err), 'warn'));
  };
}

export function clearRemoteHooks(): void {
  const remote = (useStore.getState() as unknown as { remote: Record<string, unknown> }).remote;
  remote.hire = null;
  remote.createTask = null;
  remote.patchTask = null;
  remote.patchAgent = null;
  remote.addMemory = null;
}

function apiMsg(err: unknown): string {
  if (err instanceof ApiError) return `server: ${err.message}`;
  return `server: ${(err as Error).message}`;
}

/* ── connect / disconnect ────────────────────────────────────────────── */

export async function connectServer(url: string, token: string): Promise<void> {
  const s = useStore.getState();
  s.setConnState('connecting');
  try {
    const c = new HiveClient(url.replace(/\/$/, ''), token);
    const status = await c.status(); // validates reachability + token
    client = c;

    const [agentsRes, tasksRes, memoryRes] = await Promise.all([
      c.agents(),
      c.tasks(),
      c.memory(),
    ]);
    pullAgents(agentsRes.agents);
    pullTasks(tasksRes.tasks);
    pullMemory(memoryRes.entries);

    // Backfill recent activity from the durable event log.
    try {
      const ev = await c.events(0);
      for (const e of ev.events.slice(-40)) applyEvent(e);
    } catch {
      /* non-fatal */
    }

    registerRemoteHooks();
    rt?.stop();
    rt = new Realtime(c.baseUrl, token, {
      onEvent: applyEvent,
      onStatus: (st: RtStatus, err?: string) => {
        useStore.getState().setConnState(st === 'online' ? 'online' : st === 'connecting' ? 'connecting' : 'offline', err);
      },
    });
    rt.connect();

    useStore.getState().setSettings({ connection: { mode: 'connected', url: c.baseUrl, token } });
    useStore.getState().setConnState('online');
    useStore.getState().toast(`connected · ${status.verifiedTierA} verified Tier-A`, 'success');
    useStore.getState().logActivity(`Connected to HIVE server v${status.version}`, 'system');
  } catch (err) {
    client = null;
    clearRemoteHooks();
    useStore.getState().setConnState('offline', apiMsg(err));
    useStore.getState().setSettings({ connection: { mode: 'local', url, token } });
    throw err;
  }
}

export function disconnectServer(): void {
  rt?.stop();
  rt = null;
  client = null;
  clearRemoteHooks();
  useStore.getState().setConnState('offline');
  const cur = useStore.getState().settings.connection;
  useStore.getState().setSettings({ connection: { ...cur, mode: 'local' } });
  useStore.getState().logActivity('Disconnected — offline simulation mode', 'system');
}

/** Called on app start when settings.connection.mode === 'connected'. */
export function autoConnect(): void {
  const { settings } = useStore.getState();
  const conn = settings.connection;
  if (conn?.mode === 'connected' && conn.token && conn.url) {
    void connectServer(conn.url, conn.token).catch(() => undefined);
  }
}
