import type { ServerConfig } from '../config.js';
import {
  ProviderError,
  type ChatMessage,
  type NormalizedChat,
} from './types.js';
import { guardedFetch } from './ssrf.js';

export interface AdapterRequest {
  endpoint: string;
  model: string;
  messages: ChatMessage[];
  timeoutMs?: number;
  maxTokens?: number;
}

export interface ChatAdapter {
  id: string;
  chat(req: AdapterRequest, cfg: ServerConfig): Promise<NormalizedChat>;
}

function parseRetryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(h);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return undefined;
}

async function raiseForStatus(res: Response, where: string): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  const snippet = text.slice(0, 200);
  if (res.status === 429) {
    throw new ProviderError('rate_limit', `${where}: rate limited`, {
      status: 429,
      retryAfterMs: parseRetryAfter(res),
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new ProviderError('auth', `${where}: authentication rejected (${res.status})`, {
      status: res.status,
    });
  }
  if (res.status >= 500) {
    throw new ProviderError('unavailable', `${where}: upstream ${res.status} ${snippet}`, {
      status: res.status,
    });
  }
  throw new ProviderError('invalid', `${where}: upstream ${res.status} ${snippet}`, {
    status: res.status,
  });
}

async function timedJson<T>(
  url: string,
  init: RequestInit,
  cfg: ServerConfig,
  timeoutMs: number,
  where: string
): Promise<T> {
  let res: Response;
  try {
    res = await guardedFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }, cfg);
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    const name = (err as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new ProviderError('timeout', `${where}: timed out after ${timeoutMs}ms`);
    }
    throw new ProviderError('unavailable', `${where}: ${String(err)}`);
  }
  await raiseForStatus(res, where);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ProviderError('invalid', `${where}: invalid JSON response`);
  }
}

interface OpenAIChatResponse {
  choices?: Array<{
    message?: { content?: string };
    finish_reason?: string;
  }>;
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function extractContent(data: OpenAIChatResponse, where: string): NormalizedChat {
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.length === 0) {
    throw new ProviderError('invalid', `${where}: no content in response`);
  }
  return {
    content,
    model: data.model ?? 'unknown',
    finishReason: data.choices?.[0]?.finish_reason,
    usage:
      data.usage && (data.usage.prompt_tokens !== undefined || data.usage.completion_tokens !== undefined)
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
          }
        : undefined,
  };
}

/** OpenAI-compatible chat completions. Never sends credentials (Tier-A). */
export const openaiAdapter: ChatAdapter = {
  id: 'openai',
  async chat(req, cfg) {
    const url = `${req.endpoint.replace(/\/$/, '')}/chat/completions`;
    const data = await timedJson<OpenAIChatResponse>(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
        }),
      },
      cfg,
      req.timeoutMs ?? 22_000,
      `openai(${req.endpoint})`
    );
    return extractContent(data, `openai(${req.endpoint})`);
  },
};

/** Pollinations classic GET: prompt in the path, no request body. */
export const pollinationsGetAdapter: ChatAdapter = {
  id: 'pollinations-get',
  async chat(req, cfg) {
    const system = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    let prompt = [...req.messages]
      .reverse()
      .find((m) => m.role === 'user')?.content ?? 'Hello';
    if (prompt.startsWith('{')) prompt = ` ${prompt}`; // keep classic GET off JSON bodies
    const qs = new URLSearchParams();
    if (req.model) qs.set('model', req.model);
    if (system) qs.set('system', system.slice(0, 2000));
    qs.set('seed', String(Math.floor(Math.random() * 1_000_000)));
    const url = `${req.endpoint.replace(/\/$/, '')}/${encodeURIComponent(prompt)}?${qs}`;
    let res: Response;
    try {
      res = await guardedFetch(
        url,
        { signal: AbortSignal.timeout(req.timeoutMs ?? 20_000) },
        cfg
      );
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const name = (err as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ProviderError('timeout', 'pollinations-get: timed out');
      }
      throw new ProviderError('unavailable', `pollinations-get: ${String(err)}`);
    }
    await raiseForStatus(res, 'pollinations-get');
    const text = (await res.text()).trim();
    if (!text) throw new ProviderError('invalid', 'pollinations-get: empty response');
    return { content: text, model: req.model || 'classic' };
  },
};

/**
 * AI Horde anonymous OpenAI shim. The `apikey: 0000000000` placeholder is the
 * provider's own documented anonymous credential (does not bypass access
 * control). Horde does not accept system messages — they are folded into the
 * first user message.
 */
export const hordeAdapter: ChatAdapter = {
  id: 'horde',
  async chat(req, cfg) {
    const system = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    const rest = req.messages.filter((m) => m.role !== 'system');
    if (system && rest.length > 0 && rest[0].role === 'user') {
      rest[0] = { ...rest[0], content: `${system}\n\n${rest[0].content}` };
    }
    const url = `${req.endpoint.replace(/\/$/, '')}/chat/completions`;
    const data = await timedJson<OpenAIChatResponse>(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          apikey: '0000000000', // AI Horde documented anonymous key
        },
        body: JSON.stringify({
          model: req.model || 'any',
          messages: rest,
          ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
        }),
      },
      cfg,
      req.timeoutMs ?? 45_000, // queue latency is expected
      'horde'
    );
    return extractContent(data, 'horde');
  },
};

export const ADAPTERS: Record<string, ChatAdapter> = {
  openai: openaiAdapter,
  'pollinations-get': pollinationsGetAdapter,
  horde: hordeAdapter,
};

export function getAdapter(id: string): ChatAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new ProviderError('invalid', `unknown adapter: ${id}`);
  return a;
}
