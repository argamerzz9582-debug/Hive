import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { parseBody } from '../http.js';
import { ROUTE_POLICIES, type RoutePolicy } from '../providers/types.js';

const messagesSchema = z
  .array(
    z.object({
      role: z.enum(['system', 'user', 'assistant']),
      content: z.string().min(1).max(32_000),
    })
  )
  .min(1)
  .max(32);

const chatSchema = z.object({
  messages: messagesSchema,
  model: z.string().min(1).max(120).optional(),
  providerId: z.string().min(1).max(60).optional(),
  policy: z.enum(ROUTE_POLICIES as [RoutePolicy, ...RoutePolicy[]]).optional(),
  agentId: z.string().max(60).optional(),
  taskId: z.string().max(60).optional(),
});

function getPolicy(ctx: AppContext): RoutePolicy {
  const row = ctx.db.prepare("SELECT value FROM settings_kv WHERE key = 'router.policy'").get() as
    | { value: string }
    | undefined;
  const v = (row?.value ?? 'anonymous_first') as RoutePolicy;
  return ROUTE_POLICIES.includes(v) ? v : 'anonymous_first';
}

export function registerRouterRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/router/policies', async () => ({
    policies: ROUTE_POLICIES,
    current: getPolicy(ctx),
    strictTierA: true, // global, non-overridable
  }));

  app.post('/router/policies', async (req) => {
    const body = parseBody(
      z.object({ policy: z.enum(ROUTE_POLICIES as [RoutePolicy, ...RoutePolicy[]]) }),
      req.body
    );
    ctx.db
      .prepare(
        `INSERT INTO settings_kv(key, value) VALUES('router.policy', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(body.policy);
    ctx.hub.publish('router.policy_changed', { policy: body.policy });
    return { current: body.policy };
  });

  // Selection preview — explains routing without calling any provider.
  app.post('/router/preview', async (req) => {
    const body = parseBody(chatSchema, req.body);
    const policy = body.policy ?? getPolicy(ctx);
    try {
      const candidates = ctx.router.select(policy, {
        providerId: body.providerId,
        model: body.model,
      });
      return {
        policy,
        eligible: candidates.length,
        wouldSelect: candidates.slice(0, 4).map((c, i) => ({
          providerId: c.id,
          name: c.name,
          model: body.model ?? '(registry default)',
          cooldownRemainingMs: ctx.router.cooldownRemaining(c.id),
          reason: i === 0 ? 'first candidate for policy' : 'fallback candidate',
        })),
        note: 'Selection only — no provider was contacted.',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        policy,
        eligible: 0,
        wouldSelect: [],
        note: message,
        error: message.includes('No verified Tier-A') ? 'NO_TIER_A_PROVIDER' : 'ELIGIBILITY_REJECTED',
      };
    }
  });

  app.get('/router/status', async () => {
    const recent = ctx.db
      .prepare('SELECT * FROM routing_events ORDER BY id DESC LIMIT 25')
      .all();
    return {
      policy: getPolicy(ctx),
      strictTierA: true,
      pool: ctx.router.verifiedPool().map((p) => ({
        id: p.id,
        name: p.name,
        cooldownRemainingMs: ctx.router.cooldownRemaining(p.id),
      })),
      recent,
    };
  });

  // Server-authoritative chat: eligibility enforced here, never on trust.
  app.post('/chat/completions', async (req, reply) => {
    const body = parseBody(chatSchema, req.body);
    const policy = body.policy ?? getPolicy(ctx);
    const result = await ctx.router.route({
      messages: body.messages,
      policy,
      model: body.model,
      providerId: body.providerId,
      agentId: body.agentId,
      taskId: body.taskId,
    });
    if (!result.ok) {
      reply.code(result.code === 'UPSTREAM_FAILED' ? 502 : 503);
      return {
        error: { code: result.code, message: result.message, explanation: result.explanation },
      };
    }
    return {
      id: `chat_${Date.now()}`,
      object: 'chat.completion',
      provider: result.providerId,
      model: result.model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: result.content },
          finish_reason: 'stop',
        },
      ],
      // usage only when the upstream actually reported it — never fabricated
      ...(result.usage ? { usage: result.usage } : {}),
      hive: { latencyMs: result.latencyMs, explanation: result.explanation },
    };
  });
}
