import Fastify, { type FastifyInstance } from 'fastify';
import type { AppContext } from './context.js';
import { makeAuthGuard } from './auth.js';
import { errPayload } from './http.js';
import { registerSystemRoutes, registerStatusRoute } from './routes/system.js';
import { registerProviderRoutes } from './routes/providers.js';
import { registerRouterRoutes } from './routes/routerChat.js';
import { registerHiveRoutes } from './routes/hive.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerWebhookRoutes } from './routes/webhookRoutes.js';

export function buildApp(ctx: AppContext): FastifyInstance {
  const app = Fastify({
    logger: false,
    bodyLimit: 256 * 1024,
  });

  // Keep the raw body for webhook HMAC while still parsing JSON elsewhere.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as { rawBody?: string }).rawBody = body as string;
    if (body === '') {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('access-control-allow-origin', ctx.cfg.allowOrigin);
    reply.header(
      'access-control-allow-headers',
      'authorization, content-type, x-hive-token, x-hive-signature, x-hive-timestamp, x-hive-delivery, x-hive-event'
    );
    reply.header('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') {
      reply.code(204).send();
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    const { status, body } = errPayload(err);
    reply.code(status).send(body);
  });

  registerSystemRoutes(app, ctx);
  registerWebhookRoutes(app, ctx);

  const guard = makeAuthGuard(ctx.cfg.token);
  app.register(
    async (api) => {
      api.addHook('preHandler', guard);
      registerStatusRoute(api, ctx);
      registerProviderRoutes(api, ctx);
      registerRouterRoutes(api, ctx);
      registerHiveRoutes(api, ctx);
      registerOpsRoutes(api, ctx);
    },
    { prefix: '/api' }
  );

  return app;
}
