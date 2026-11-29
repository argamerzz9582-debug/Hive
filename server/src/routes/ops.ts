import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { parseBody } from '../http.js';
import {
  createSchedule,
  listSchedules,
  setScheduleState,
  ScheduleError,
} from '../scheduler.js';
import { createWebhook, listWebhooks, deleteWebhook } from '../webhooks.js';

export function registerOpsRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ── events (polling fallback / initial cursor sync) ──────────────────
  app.get('/events', async (req) => {
    const q = req.query as { cursor?: string; limit?: string };
    const cursor = Number(q.cursor ?? 0) || 0;
    const limit = Math.min(Number(q.limit ?? 200) || 200, 500);
    const events = ctx.hub.since(cursor, limit);
    return { events, cursor: ctx.hub.latestCursor() };
  });

  // ── schedules ────────────────────────────────────────────────────────
  app.get('/schedules', async () => ({ schedules: listSchedules(ctx.db) }));

  app.post('/schedules', async (req) => {
    const body = parseBody(
      z.object({
        name: z.string().min(1).max(120),
        kind: z.enum(['once', 'interval', 'daily']),
        spec: z.record(z.string(), z.unknown()),
        timezone: z.string().max(60).optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
        enabled: z.boolean().optional(),
      }),
      req.body
    );
    try {
      const schedule = createSchedule(ctx.db, body);
      ctx.hub.publish('schedule.created', { scheduleId: schedule.id, name: schedule.name });
      return { schedule };
    } catch (err) {
      if (err instanceof ScheduleError) {
        const e = err as Error & { code?: string };
        throw Object.assign(new Error(e.message), { code: e.code });
      }
      throw err;
    }
  });

  app.patch('/schedules/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = parseBody(
      z.object({ paused: z.boolean().optional(), enabled: z.boolean().optional() }),
      req.body ?? {}
    );
    const schedule = setScheduleState(ctx.db, id, body);
    ctx.hub.publish('schedule.updated', { scheduleId: id, paused: schedule.paused, enabled: schedule.enabled });
    return { schedule };
  });

  app.delete('/schedules/:id', async (req) => {
    const { id } = req.params as { id: string };
    const info = ctx.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    if (info.changes === 0) {
      const err = new Error(`schedule not found: ${id}`) as Error & { code?: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    return { deleted: id };
  });

  // ── webhooks ─────────────────────────────────────────────────────────
  app.get('/webhooks', async () => ({ webhooks: listWebhooks(ctx.db) }));

  app.post('/webhooks', async (req) => {
    const body = parseBody(
      z.object({
        name: z.string().min(1).max(120),
        eventMap: z.record(z.string(), z.string()).optional(),
      }),
      req.body
    );
    const wh = createWebhook(ctx.db, body);
    ctx.hub.publish('webhook.created', { webhookId: wh.id, name: wh.name });
    return {
      webhook: { id: wh.id, name: wh.name, pathToken: wh.path_token, eventMap: JSON.parse(wh.event_map) },
      // secret shown exactly once
      secret: wh.secretOnce,
      url: `/hooks/${wh.path_token}`,
    };
  });

  app.delete('/webhooks/:id', async (req) => {
    const { id } = req.params as { id: string };
    if (!deleteWebhook(ctx.db, id)) {
      const err = new Error(`webhook not found: ${id}`) as Error & { code?: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    return { deleted: id };
  });

  app.get('/webhooks/:id/events', async (req) => {
    const { id } = req.params as { id: string };
    return {
      events: ctx.db
        .prepare('SELECT id, delivery_id, signature_ok, received_at, status, error, size FROM webhook_events WHERE webhook_id = ? ORDER BY id DESC LIMIT 100')
        .all(id),
    };
  });
}
