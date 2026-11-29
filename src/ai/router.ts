/* Free anonymous model routing.
 *
 * A failover router over keyless/free OpenAI-compatible endpoints, inspired by
 * the free-provider catalogs in these repos (credits in Settings → Credits):
 *   mnfst/awesome-free-llm-apis · itsPremkumar/omniroute-free-ai-providers
 *   IdoY12/awesome-free-ai-apis · mr2k08/LLM-APIs · Vijisdurai/free-llm-apis
 *   GaganAJ-45/awesome-free-LLM-API-S · pollinations/pollinations
 *   HeyPuter/puter · Haidra-Org/AI-Horde · cheaper-inference/OmniRoute
 *
 * How it routes:
 *   1. Build an ordered candidate list — the agent's own model first, then the
 *      healthy pool (auto mode starts at the least-recently-used provider, so
 *      the office spreads load instead of hammering one host).
 *   2. Try each with a timeout. 429/5xx/network → mark a cooldown and SHIFT to
 *      the next model/provider automatically ("auto-shift").
 *   3. Cooldowns are remembered per provider; a cooled-down candidate is
 *      skipped until it expires (unless everything is cooling down).
 *
 * Nothing here phones home to us: requests go browser → provider directly. */

export interface RouteMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ProviderId =
  | 'pollinations'
  | 'pollinations-get'
  | 'puter'
  | 'aihorde'
  | 'kilo'
  | 'kepler';

export interface Candidate {
  provider: ProviderId;
  label: string;
  /** Model id shown to the provider (omit for provider default). */
  model?: string;
  kind: 'openai' | 'openai-get' | 'puter';
  baseUrl?: string;
}

export interface ProviderHealth {
  provider: ProviderId;
  label: string;
  state: 'ok' | 'cooling' | 'error' | 'idle';
  cooldownUntil: number;
  lastMs?: number;
  lastModel?: string;
  successes: number;
  failures: number;
}

export interface RouteResult {
  text: string;
  provider: ProviderId;
  providerLabel: string;
  model: string;
  ms: number;
  /** One line per attempt, ready for the terminal. */
  trail: string[];
}

export type RouteOutcome =
  | { ok: true; result: RouteResult }
  | { ok: false; error: string; trail: string[] };

/* ── registry ─────────────────────────────────────────────────────────── */

const OPENAI_STYLE: Array<Omit<Candidate, 'model'> & { model?: string }> = [
  {
    provider: 'pollinations',
    label: 'Pollinations',
    kind: 'openai',
    baseUrl: 'https://text.pollinations.ai/v1',
    model: 'openai'
  },
  {
    provider: 'pollinations-get',
    label: 'Pollinations (classic)',
    kind: 'openai-get',
    baseUrl: 'https://text.pollinations.ai',
    model: 'openai'
  },
  { provider: 'aihorde', label: 'AI Horde', kind: 'openai', baseUrl: 'https://oai.aihorde.net/v1', model: 'any' },
  { provider: 'kilo', label: 'Kilo Gateway', kind: 'openai', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
  { provider: 'kepler', label: 'Kepler · OVH', kind: 'openai', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1' }
];

const PUTER: Candidate = { provider: 'puter', label: 'Puter', kind: 'puter' };

/** Health state, exported for Settings → Free routing. */
const health = new Map<ProviderId, ProviderHealth>();
let lastUsed = new Map<ProviderId, number>();

function hp(provider: ProviderId, label: string): ProviderHealth {
  let h = health.get(provider);
  if (!h) {
    h = { provider, label, state: 'idle', cooldownUntil: 0, successes: 0, failures: 0 };
    health.set(provider, h);
  }
  return h;
}

// Seed the board so Settings renders without waiting for a first call.
for (const c of [...OPENAI_STYLE, PUTER]) hp(c.provider, c.label);

const listeners = new Set<() => void>();
/** Cached snapshot — useSyncExternalStore requires Object.is-stable results. */
let snapshotCache: ProviderHealth[] = [];
function rebuildSnapshot(): void {
  snapshotCache = [...health.values()].map((h) => ({ ...h }));
}
export function subscribeRouteHealth(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function routeHealthSnapshot(): ProviderHealth[] {
  return snapshotCache;
}
function notify() {
  rebuildSnapshot();
  listeners.forEach((fn) => fn());
}
// Initial cached snapshot (the seed loop above already filled `health`).
rebuildSnapshot();

/* ── cooldowns ────────────────────────────────────────────────────────── */

const COOL = {
  rate: 45_000, // 429 — pollinations asks ~1 req / 6–15s; back off properly
  server: 30_000, // 5xx / network / timeout
  auth: 15 * 60_000, // 401/403 — key/config problem, don't keep knocking
  request: 10 * 60_000 // other 4xx — bad model id etc.
};

function cool(provider: ProviderId, ms: number, note: string) {
  const h = health.get(provider)!;
  h.state = ms >= COOL.auth ? 'error' : 'cooling';
  h.cooldownUntil = Date.now() + ms;
  h.failures++;
  notify();
  return note;
}

function warm(provider: ProviderId, ms: number, model: string) {
  const h = health.get(provider)!;
  h.state = 'ok';
  h.cooldownUntil = 0;
  h.lastMs = ms;
  h.lastModel = model;
  h.successes++;
  lastUsed.set(provider, Date.now());
  notify();
}

function coolingDown(c: Candidate): boolean {
  const h = health.get(c.provider);
  return !!h && h.cooldownUntil > Date.now();
}

/* ── model discovery (pollinations) ───────────────────────────────────── */

let discovered: string[] | null = null;
let discovering: Promise<string[]> | null = null;

/** The classic pollinations model catalogue is public — ask it once so the
 *  router only offers models that actually exist today. */
async function discoverPollinationsModels(): Promise<string[]> {
  if (discovered) return discovered;
  if (discovering) return discovering;
  discovering = (async () => {
    try {
      const res = await fetchWithTimeout('https://text.pollinations.ai/models', {}, 8000);
      if (!res.ok) return [];
      const data = (await res.json()) as Array<{ name?: string; id?: string }>;
      const names = data
        .map((m) => m.name ?? m.id)
        .filter((n): n is string => typeof n === 'string' && n.length > 0);
      // Prefer small/fast classics first; anything valid beats a stale guess.
      const prefer = ['openai', 'mistral', 'deepseek', 'llama'];
      names.sort((a, b) => {
        const ra = prefer.indexOf(a);
        const rb = prefer.indexOf(b);
        return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
      });
      discovered = names.slice(0, 8);
      return discovered;
    } catch {
      return [];
    } finally {
      discovering = null;
    }
  })();
  return discovering;
}

/* ── puter (script SDK, no CORS involved) ─────────────────────────────── */

let puterPromise: Promise<boolean> | null = null;

function loadPuter(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as any).puter?.ai?.chat) return Promise.resolve(true);
  if (puterPromise) return puterPromise;
  puterPromise = new Promise<boolean>((resolve) => {
    const el = document.createElement('script');
    el.src = 'https://js.puter.com/v2/';
    el.async = true;
    const done = (ok: boolean) => {
      puterPromise = null;
      resolve(ok);
    };
    el.onload = () => done(!!(window as any).puter?.ai?.chat);
    el.onerror = () => done(false);
    document.head.appendChild(el);
    setTimeout(() => done(!!(window as any).puter?.ai?.chat), 9000);
  });
  return puterPromise;
}

/* ── fetch helper ─────────────────────────────────────────────────────── */

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function contentOf(data: any): string | null {
  const c =
    data?.choices?.[0]?.message?.content ??
    data?.choices?.[0]?.text ??
    data?.message?.content ??
    data?.text ??
    (typeof data === 'string' ? data : null);
  if (typeof c === 'string' && c.trim()) return c.trim();
  if (Array.isArray(c)) {
    const joined = c
      .map((part: any) => (typeof part === 'string' ? part : part?.text ?? ''))
      .join('')
      .trim();
    if (joined) return joined;
  }
  return null;
}

/* ── candidate ordering ───────────────────────────────────────────────── */

export interface RouteOptions {
  messages: RouteMessage[];
  /** The agent's own model: 'auto-free' or 'free:<provider>' pin. */
  preferredModel?: string;
  autoShift?: boolean;
  /** Smaller max tokens keeps free-tier usage polite. */
  maxTokens?: number;
}

function baseCandidates(): Candidate[] {
  return [...OPENAI_STYLE.map((c) => ({ ...c })), PUTER];
}

/** Ordered attempt list: preferred first, then least-recently-used healthy
 *  pool (auto-shift chain). */
function orderCandidates(opts: RouteOptions): Candidate[] {
  const pool = baseCandidates();
  const pref = opts.preferredModel ?? 'auto-free';

  let head: Candidate[] = [];
  if (pref.startsWith('free:')) {
    const want = pref.slice(5) as ProviderId;
    head = pool.filter((c) => c.provider === want);
    pool.splice(0, pool.length, ...pool.filter((c) => c.provider !== want));
  }

  // LRU among the rest: the provider we used longest ago goes first.
  const sorted = [...pool].sort((a, b) => {
    const ha = health.get(a.provider)!;
    const hb = health.get(b.provider)!;
    const ca = ha.cooldownUntil > Date.now() ? 1 : 0;
    const cb = hb.cooldownUntil > Date.now() ? 1 : 0;
    if (ca !== cb) return ca - cb; // healthy first
    return (lastUsed.get(a.provider) ?? 0) - (lastUsed.get(b.provider) ?? 0);
  });

  return [...head, ...sorted];
}

/* ── one attempt ──────────────────────────────────────────────────────── */

async function attempt(
  c: Candidate,
  opts: RouteOptions
): Promise<{ text: string; model: string }> {
  const system = opts.messages.find((m) => m.role === 'system')?.content;
  const turns = opts.messages.filter((m) => m.role !== 'system');

  if (c.kind === 'puter') {
    const ok = await loadPuter();
    if (!ok) throw Object.assign(new Error('puter script unavailable'), { cool: COOL.server });
    const puter = (window as any).puter;
    const arg = turns.map((m) => ({ role: m.role, content: m.content }));
    const res: any = await Promise.race([
      puter.ai.chat(arg),
      new Promise((_, rej) => setTimeout(() => rej(new Error('puter timeout')), 20000))
    ]);
    const text = contentOf(res);
    if (!text) throw Object.assign(new Error('puter empty reply'), { cool: COOL.server });
    return { text, model: 'puter-default' };
  }

  if (c.kind === 'openai-get') {
    const lastUser = [...turns].reverse().find((m) => m.role === 'user')?.content ?? '';
    const url =
      `${c.baseUrl}/${encodeURIComponent(lastUser)}` +
      `?model=${encodeURIComponent(c.model ?? 'openai')}` +
      (system ? `&system=${encodeURIComponent(system)}` : '') +
      `&seed=${Math.floor(Math.random() * 100000)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, 20000);
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        cool: res.status === 429 ? COOL.rate : res.status >= 500 ? COOL.server : COOL.request,
        status: res.status
      });
    }
    const text = (await res.text()).trim();
    if (!text || text.startsWith('{')) throw Object.assign(new Error('bad body'), { cool: COOL.server });
    return { text, model: c.model ?? 'openai' };
  }

  // openai chat completions
  const model = c.model ?? 'default';
  const res = await fetchWithTimeout(
    `${c.baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.provider === 'aihorde' ? { apikey: '0000000000' } : {}) },
      body: JSON.stringify({
        model,
        messages: opts.messages,
        max_tokens: opts.maxTokens ?? 420,
        stream: false
      })
    },
    22000
  );
  if (!res.ok) {
    const status = res.status;
    throw Object.assign(new Error(`HTTP ${status}`), {
      cool: status === 429 ? COOL.rate : status === 401 || status === 403 ? COOL.auth : status >= 500 ? COOL.server : COOL.request,
      status
    });
  }
  const data = await res.json();
  const text = contentOf(data);
  if (!text) throw Object.assign(new Error('empty reply'), { cool: COOL.server });
  return { text, model: typeof data?.model === 'string' ? data.model : model };
}

/* ── the route ────────────────────────────────────────────────────────── */

/** Minimum gap between SIMULATION-initiated calls (keeps free tiers happy). */
const SIM_MIN_GAP = 10_000;
let lastRouteAt = 0;
export function routeCooldownRemaining(): number {
  return Math.max(0, lastRouteAt + SIM_MIN_GAP - Date.now());
}

export async function routeChat(opts: RouteOptions): Promise<RouteOutcome> {
  // Refresh the pollinations catalogue in the background; first call may run
  // with the static list, later calls get live model ids.
  void discoverPollinationsModels().then((names) => {
    if (names.length) {
      const pin = OPENAI_STYLE.find((c) => c.provider === 'pollinations');
      if (pin) pin.model = names[0];
      const get = OPENAI_STYLE.find((c) => c.provider === 'pollinations-get');
      if (get) get.model = names[0];
    }
  });

  const autoShift = opts.autoShift !== false;
  let chain = orderCandidates(opts);
  if (!autoShift && opts.preferredModel?.startsWith('free:')) {
    chain = chain.slice(0, 1);
  }

  // If everything is cooling, use the soonest-to-recover candidate anyway.
  if (chain.every(coolingDown)) {
    chain = [...chain].sort(
      (a, b) => (health.get(a.provider)!.cooldownUntil) - (health.get(b.provider)!.cooldownUntil)
    );
    chain = chain.slice(0, 1);
  }

  const trail: string[] = [];
  let lastError = 'no providers configured';

  for (const c of chain) {
    if (coolingDown(c)) {
      const wait = Math.ceil((health.get(c.provider)!.cooldownUntil - Date.now()) / 1000);
      trail.push(`· ${c.label} cooling down (${wait}s) — skipping`);
      continue;
    }
    trail.push(`→ trying ${c.label}${c.model ? ` · ${c.model}` : ''} …`);
    const t0 = performance.now();
    try {
      const { text, model } = await attempt(c, opts);
      const ms = Math.round(performance.now() - t0);
      warm(c.provider, ms, model);
      lastRouteAt = Date.now();
      return {
        ok: true,
        result: {
          text,
          provider: c.provider,
          providerLabel: c.label,
          model,
          ms,
          trail
        }
      };
    } catch (err: any) {
      const ms = Math.round(performance.now() - t0);
      const status = err?.status as number | undefined;
      const reason = err?.message ?? 'failed';
      const note = cool(c.provider, err?.cool ?? COOL.server, reason);
      lastError = `${c.label}: ${note}`;
      trail.push(
        `↩ ${c.label} ${status ? `HTTP ${status}` : note} — ${status === 429 || note.includes('429') ? 'rate-limited, auto-shifting…' : 'shifting…'} (${ms}ms)`
      );
      if (!autoShift) break;
    }
  }

  return { ok: false, error: lastError, trail };
}
