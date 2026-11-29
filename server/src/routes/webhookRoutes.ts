import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { handleWebhook } from '../webhooks.js';

/** Unauthenticated by bearer — HMAC signature is the credential here. */
export function registerWebhookRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/hooks/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const rawBody = (req as { rawBody?: string }).rawBody ?? '';
    const result = handleWebhook(ctx.db, ctx.hub, token, {
      rawBody,
      signature: req.headers['x-hive-signature'] as string | undefined,
      timestamp: req.headers['x-hive-timestamp'] as string | undefined,
      deliveryId: req.headers['x-hive-delivery'] as string | undefined,
      eventType: req.headers['x-hive-event'] as string | undefined,
    });
    reply.code(result.status);
    return result.body;
  });
}
