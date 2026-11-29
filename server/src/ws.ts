import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { AppContext } from './context.js';
import { checkWsToken } from './auth.js';
import type { StoredEvent } from './events.js';

const MAX_BUFFERED = 8 * 1024 * 1024;

/** Wire envelope: `type` is the frame kind; the event name lives in `eventType`. */
function envelope(ev: StoredEvent): Record<string, unknown> {
  return { type: 'event', id: ev.id, ts: ev.ts, eventType: ev.type, payload: ev.payload };
}

function send(ws: WebSocket, obj: unknown): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > MAX_BUFFERED) {
    // Backpressure: drop the connection; the client resumes from its cursor.
    ws.close(1013, 'backpressure');
    return false;
  }
  ws.send(JSON.stringify(obj));
  return true;
}

/**
 * Realtime event stream: /ws?token=…&cursor=… replays missed events, then
 * streams new ones. Clients reconcile durable state via GET /api/events.
 */
export function attachWs(app: import('fastify').FastifyInstance, ctx: AppContext): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    if (!checkWsToken(url, ctx.cfg.token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    let cursor = Number(url.searchParams.get('cursor') ?? 0);
    if (!Number.isFinite(cursor) || cursor < 0) cursor = 0;

    const replay = (from: number) => {
      for (const ev of ctx.hub.since(from, 500)) {
        if (!send(ws, envelope(ev))) return;
        cursor = ev.id;
      }
    };
    // hello first so clients learn their cursor before the backlog streams.
    send(ws, { type: 'hello', cursor, serverTime: new Date().toISOString() });
    replay(cursor);

    const unsub = ctx.hub.subscribe((ev: StoredEvent) => {
      if (ev.id > cursor) {
        if (send(ws, envelope(ev))) cursor = ev.id;
      }
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data)) as { type?: string; cursor?: number };
        if (msg.type === 'hello' && typeof msg.cursor === 'number') {
          replay(msg.cursor);
          send(ws, { type: 'hello', cursor, serverTime: new Date().toISOString() });
        } else if (msg.type === 'ping') {
          send(ws, { type: 'pong', t: Date.now() });
        }
      } catch {
        send(ws, { type: 'error', message: 'bad frame' });
      }
    });

    ws.on('close', () => unsub());
    ws.on('error', () => unsub());
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.ping();
    }
  }, 30_000);
  heartbeat.unref?.();

  return wss;
}
