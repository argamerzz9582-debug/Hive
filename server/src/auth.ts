import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** Bearer-token guard for every /api route except health. */
export function makeAuthGuard(token: string) {
  return async function guard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const auth = req.headers.authorization;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    const alt = req.headers['x-hive-token'];
    const provided = bearer ?? (typeof alt === 'string' ? alt : undefined);
    if (!provided || !safeEqual(provided, token)) {
      await reply.code(401).send({
        error: { code: 'UNAUTHORIZED', message: 'missing or invalid HIVE token' },
      });
    }
  };
}

export function checkWsToken(url: URL, token: string): boolean {
  const provided = url.searchParams.get('token') ?? '';
  return provided.length > 0 && safeEqual(provided, token);
}
