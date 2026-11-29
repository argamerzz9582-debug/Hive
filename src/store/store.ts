import { create } from 'zustand';
import type { OfficeCharacterName } from '@/scene/office/castRoster';

/* ── Model ─────────────────────────────────────────────────────────────── */

export type StatusKind = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'success';

export type StationKind = 'desk' | 'shelf' | 'terminal' | 'web' | 'board' | 'cafe';

export interface TermLine {
  id: number;
  text: string;
  kind: 'cmd' | 'out' | 'sys' | 'err' | 'thought';
  ts: number;
}

export interface Agent {
  id: string;
  name: string;
  role: string;
  engine: string;
  model: string;
  character: OfficeCharacterName;
  status: StatusKind;
  /** Short human action text, e.g. "reading SPEC.md". */
  action: string;
  station: StationKind;
  tokens: number;
  /** Index into the office's primary seat list. */
  seat: number;
  terminal: TermLine[];
  createdAt: number;
}

export type TaskStatus = 'todo' | 'doing' | 'blocked' | 'done';

export interface TaskAsk {
  q: string;
  options?: string[];
  recommended?: number;
  a?: string;
  dismissed?: boolean;
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: TaskStatus;
  priority: number;
  createdAt: string;
  ask?: TaskAsk;
}

export interface MemoryEntry {
  id: string;
  title: string;
  body: string;
  tags: string[];
  agent: string;
  updatedAt: number;
}

export interface ActivityItem {
  id: string;
  ts: number;
  text: string;
  kind: 'task' | 'agent' | 'ask' | 'system';
}

export interface AskItem {
  id: string;
  agent: string;
  character: OfficeCharacterName;
  q: string;
  options?: string[];
  recommended?: number;
  createdAt: number;
  answer?: string;
}

export interface ToastMsg {
  id: string;
  text: string;
  kind: 'info' | 'success' | 'warn';
}

export interface EngineInfo {
  id: string;
  label: string;
  ready: boolean;
  models: string[];
}

export interface Settings {
  theme: 'light' | 'dark';
  season: 'none' | 'halloween';
  hiveName: string;
  onboarded: boolean;
  /** Free routing: on a rate limit, shift to the next model/provider. */
  autoShift: boolean;
  /** Hybrid mode: connect to a self-hosted HIVE execution server. */
  connection: { mode: 'local' | 'connected'; url: string; token: string };
}

/** Write-through hooks registered by src/api/sync.ts while connected. */
export interface RemoteHooks {
  hire:
    | ((
        a: Omit<Agent, 'id' | 'createdAt' | 'tokens' | 'terminal' | 'status' | 'action' | 'station'>,
        idOverride?: string
      ) => string | Promise<string>)
    | null;
  createTask:
    | ((t: Pick<Task, 'title' | 'description' | 'assignee' | 'priority'>) => void)
    | null;
  patchTask: ((id: string, patch: Partial<Task>) => void) | null;
  patchAgent: ((id: string, patch: Partial<Agent>) => void) | null;
  addMemory: ((m: Omit<MemoryEntry, 'id' | 'updatedAt'>) => void) | null;
}

/* ── Engines (same list as the desktop app) ────────────────────────────── */

export const ENGINES: EngineInfo[] = [
  {
    id: 'free-route',
    label: 'Free AI · anon',
    ready: true,
    models: [
      'auto-free',
      'free:pollinations',
      'free:puter',
      'free:aihorde',
      'free:kilo',
      'free:kepler'
    ]
  },
  { id: 'claude-code', label: 'Claude Code', ready: true, models: ['claude-sonnet-4.5', 'claude-opus-4.1', 'claude-haiku-4.5'] },
  { id: 'codex', label: 'Codex', ready: true, models: ['gpt-5.1-codex', 'gpt-5-codex'] },
  { id: 'gemini-cli', label: 'Gemini CLI', ready: true, models: ['gemini-3-flash', 'gemini-3-pro'] },
  { id: 'grok', label: 'Grok', ready: false, models: ['grok-4', 'grok-4-fast'] },
  { id: 'kimi-code', label: 'Kimi Code', ready: false, models: ['kimi-k2'] },
  { id: 'qwen', label: 'Qwen', ready: false, models: ['qwen3-coder'] },
  { id: 'opencode', label: 'OpenCode', ready: false, models: ['zen-go'] },
  { id: 'crush', label: 'Crush', ready: false, models: ['default'] },
  { id: 'pi', label: 'Pi', ready: false, models: ['pi-5'] },
  { id: 'copilot', label: 'GitHub Copilot', ready: false, models: ['gpt-5', 'claude-sonnet-4.5'] },
  { id: 'cursor', label: 'Cursor', ready: false, models: ['composer-1'] },
  { id: 'antigravity', label: 'Antigravity', ready: false, models: ['gemini-3-pro'] }
];

export const ORCHESTRATOR = 'michael';

/* ── Store ─────────────────────────────────────────────────────────────── */

const LS_KEY = 'munder-difflin-android.v1';

let seq = 0;
export const uid = (p = 'id') => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface AppState {
  agents: Agent[];
  tasks: Task[];
  asks: AskItem[];
  memory: MemoryEntry[];
  activity: ActivityItem[];
  toasts: ToastMsg[];
  selectedId: string | null;
  settings: Settings;
  lineSeq: number;
  /** Server connection runtime state (not persisted). */
  connStatus: 'offline' | 'connecting' | 'online';
  connError?: string;
  /** Write-through hooks — non-null only while connected. */
  remote: RemoteHooks;

  // actions
  setSettings: (patch: Partial<Settings>) => void;
  setConnState: (status: AppState['connStatus'], error?: string) => void;
  select: (id: string | null) => void;
  hire: (
    a: Omit<Agent, 'id' | 'createdAt' | 'tokens' | 'terminal' | 'status' | 'action' | 'station'>,
    idOverride?: string
  ) => string;
  fire: (id: string) => void;
  patchAgent: (id: string, patch: Partial<Agent>) => void;
  pushLine: (id: string, line: Omit<TermLine, 'id' | 'ts'>) => void;
  nextLineSeq: () => number;
  addTask: (t: Pick<Task, 'title' | 'description' | 'assignee' | 'priority'>) => void;
  patchTask: (id: string, patch: Partial<Task>) => void;
  removeTask: (id: string) => void;
  addAsk: (a: Omit<AskItem, 'id' | 'createdAt'>) => void;
  answerAsk: (id: string, answer: string) => void;
  dismissAsk: (id: string) => void;
  addMemory: (m: Omit<MemoryEntry, 'id' | 'updatedAt'>) => void;
  logActivity: (text: string, kind: ActivityItem['kind']) => void;
  toast: (text: string, kind?: ToastMsg['kind']) => void;
  dismissToast: (id: string) => void;
  hydrate: () => void;
}

const defaults = (): AppState => ({
  agents: [],
  tasks: [],
  asks: [],
  memory: [],
  activity: [],
  toasts: [],
  selectedId: null,
  settings: {
    theme: 'light',
    season: 'none',
    hiveName: 'Dunder Mifflin',
    onboarded: false,
    autoShift: true,
    connection: { mode: 'local', url: 'http://localhost:8787', token: '' }
  },
  lineSeq: 0,
  connStatus: 'offline',
  connError: undefined,
  remote: { hire: null, createTask: null, patchTask: null, patchAgent: null, addMemory: null },
  setSettings: () => {},
  setConnState: () => {},
  select: () => {},
  hire: () => '',
  fire: () => {},
  patchAgent: () => {},
  pushLine: () => {},
  nextLineSeq: () => 0,
  addTask: () => {},
  patchTask: () => {},
  removeTask: () => {},
  addAsk: () => {},
  answerAsk: () => {},
  dismissAsk: () => {},
  addMemory: () => {},
  logActivity: () => {},
  toast: () => {},
  dismissToast: () => {},
  hydrate: () => {}
});

export const useStore = create<AppState>((set, get) => ({
  ...defaults(),

  setSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),

  setConnState: (status, error) => set({ connStatus: status, connError: error }),

  select: (id) => set({ selectedId: id }),

  hire: (a, idOverride) => {
    const id = idOverride ?? uid('agent');
    const agent: Agent = {
      ...a,
      id,
      status: 'idle',
      action: 'settling in',
      station: 'desk',
      tokens: 0,
      terminal: [
        { id: get().nextLineSeq(), text: `$ ${a.engine} --resume`, kind: 'cmd', ts: Date.now() },
        { id: get().nextLineSeq(), text: `● ${a.name} clocked in as ${a.role.toLowerCase()}.`, kind: 'sys', ts: Date.now() }
      ],
      createdAt: Date.now()
    };
    set((s) => ({ agents: [...s.agents, agent] }));
    get().logActivity(`${a.name} joined the office as ${a.role.toLowerCase()}`, 'agent');
    get().toast(`${a.name} ${enToast.hired}`, 'success');
    persist(set, get);
    return id;
  },

  fire: (id) => {
    const agent = get().agents.find((x) => x.id === id);
    set((s) => ({
      agents: s.agents.filter((x) => x.id !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
      tasks: s.tasks.map((t) => (t.assignee === agent?.name ? { ...t, assignee: undefined } : t))
    }));
    if (agent) get().logActivity(`${agent.name} was let go`, 'agent');
    persist(set, get);
  },

  patchAgent: (id, patch) => {
    if (get().remote.patchAgent && patch.model) {
      get().remote.patchAgent!(id, patch);
    }
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
    persistSoon();
  },

  pushLine: (id, line) => {
    set((s) => ({
      agents: s.agents.map((a) =>
        a.id === id
          ? {
              ...a,
              terminal: [...a.terminal, { ...line, id: s.lineSeq + 1, ts: Date.now() }].slice(-200)
            }
          : a
      ),
      lineSeq: s.lineSeq + 1
    }));
  },

  nextLineSeq: () => {
    const v = get().lineSeq + 1;
    set({ lineSeq: v });
    return v;
  },

  addTask: (t) => {
    // Connected mode: the server ledger is authoritative — no local twin.
    if (get().remote.createTask) {
      get().remote.createTask!(t);
      return;
    }
    const task: Task = {
      ...t,
      id: uid('task'),
      status: 'todo',
      createdAt: new Date().toISOString()
    };
    set((s) => ({ tasks: [task, ...s.tasks] }));
    get().logActivity(`New task: ${t.title}`, 'task');
    persist(set, get);
  },

  patchTask: (id, patch) => {
    // Write-through to the server when connected; optimistic local update.
    if (get().remote.patchTask && (patch.status || patch.assignee !== undefined)) {
      get().remote.patchTask!(id, patch);
    }
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
    persistSoon();
  },

  removeTask: (id) => {
    set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));
    persist(set, get);
  },

  addAsk: (a) => {
    const ask: AskItem = { ...a, id: uid('ask'), createdAt: Date.now() };
    set((s) => ({ asks: [ask, ...s.asks] }));
    get().logActivity(`${a.agent}: ${a.q}`, 'ask');
    get().toast(`${a.agent} ${enToast.askNew}`, 'warn');
    persist(set, get);
  },

  answerAsk: (id, answer) => {
    set((s) => ({
      asks: s.asks.map((x) => (x.id === id ? { ...x, answer } : x)),
      tasks: s.tasks.map((t) => (t.ask && !t.ask.a && !t.ask.dismissed && s.asks.find((x) => x.id === id)?.q === t.ask.q ? { ...t, ask: { ...t.ask, a: answer } } : t))
    }));
    get().logActivity(`You answered: ${answer}`, 'ask');
    persist(set, get);
  },

  dismissAsk: (id) => {
    const ask = get().asks.find((x) => x.id === id);
    set((s) => ({
      asks: s.asks.filter((x) => x.id !== id),
      tasks: s.tasks.map((t) => (t.ask && !t.ask.a && t.ask.q === ask?.q ? { ...t, ask: { ...t.ask, dismissed: true } } : t))
    }));
    persist(set, get);
  },

  addMemory: (m) => {
    if (get().remote.addMemory) {
      get().remote.addMemory!(m);
      return;
    }
    const entry: MemoryEntry = { ...m, id: uid('mem'), updatedAt: Date.now() };
    set((s) => ({ memory: [entry, ...s.memory].slice(0, 200) }));
    persistSoon();
  },

  logActivity: (text, kind) => {
    set((s) => ({
      activity: [{ id: uid('act'), ts: Date.now(), text, kind }, ...s.activity].slice(0, 120)
    }));
    persistSoon();
  },

  toast: (text, kind = 'info') => {
    const t: ToastMsg = { id: uid('toast'), text, kind };
    // Keep the stack shallow: a burst of hires should not bury the floor.
    set((s) => ({ toasts: [...s.toasts, t].slice(-3) }));
    setTimeout(() => get().dismissToast(t.id), 3400);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  hydrate: () => {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as Partial<AppState>;
      set((s) => ({
        agents: data.agents ?? s.agents,
        tasks: data.tasks ?? s.tasks,
        asks: data.asks ?? s.asks,
        memory: data.memory ?? s.memory,
        activity: data.activity ?? s.activity,
        settings: { ...s.settings, ...(data.settings ?? {}) }
      }));
    } catch {
      /* corrupted storage — start fresh */
    }
  }
}));

const enToast = { hired: 'hired', askNew: 'needs your answer' };

/* ── Persistence (debounced) ───────────────────────────────────────────── */

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist(set: unknown, get: () => AppState) {
  const s = get();
  const data = {
    agents: s.agents,
    tasks: s.tasks,
    asks: s.asks,
    memory: s.memory,
    activity: s.activity.slice(0, 60),
    settings: s.settings
  };
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch {
    /* quota — non-fatal */
  }
}

function persistSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persist(undefined, useStore.getState);
  }, 600);
}
