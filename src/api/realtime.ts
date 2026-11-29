import type { ServerEvent } from './types';

export type RtStatus = 'connecting' | 'online' | 'offline';

export interface RealtimeHandlers {
  onEvent: (ev: ServerEvent) => void;
  onStatus: (status: RtStatus, error?: string) => void;
}

function toWsUrl(baseUrl: string, token: string, cursor: number): string {
  const u = new URL(baseUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws';
  u.search = `token=${encodeURIComponent(token)}&cursor=${cursor}`;
  return u.toString();
}

/** WebSocket event stream with cursor replay + exponential-backoff reconnect. */
export class Realtime {
  private ws: WebSocket | null = null;
  private cursor = 0;
  private stopped = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private baseUrl: string,
    private token: string,
    private handlers: RealtimeHandlers
  ) {}

  connect(): void {
    if (this.stopped) return;
    this.handlers.onStatus('connecting');
    try {
      this.ws = new WebSocket(toWsUrl(this.baseUrl, this.token, this.cursor));
    } catch (err) {
      this.scheduleReconnect((err as Error).message);
      return;
    }
    this.ws.onopen = () => {
      this.attempt = 0;
    };
    this.ws.onmessage = (msg) => {
      try {
        const frame = JSON.parse(String(msg.data)) as {
          type?: string;
          cursor?: number;
          id?: number;
          ts?: string;
          eventType?: string;
          payload?: Record<string, unknown>;
        };
        if (frame.type === 'hello') {
          if (typeof frame.cursor === 'number') this.cursor = Math.max(this.cursor, frame.cursor);
          this.handlers.onStatus('online');
        } else if (frame.type === 'event' && typeof frame.id === 'number') {
          if (frame.id <= this.cursor) return; // idempotent replay
          this.cursor = frame.id;
          this.handlers.onEvent({
            id: frame.id,
            ts: frame.ts ?? new Date().toISOString(),
            type: frame.eventType ?? 'unknown',
            payload: frame.payload ?? {},
          });
        }
      } catch {
        /* ignore malformed frames */
      }
    };
    this.ws.onerror = () => {
      /* onclose handles reconnect */
    };
    this.ws.onclose = (ev) => {
      if (this.stopped) {
        this.handlers.onStatus('offline');
        return;
      }
      this.scheduleReconnect(ev.reason || `closed (${ev.code})`);
    };
  }

  private scheduleReconnect(reason: string): void {
    this.handlers.onStatus('offline', reason);
    if (this.timer) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5));
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
    this.ws = null;
    this.handlers.onStatus('offline');
  }
}
