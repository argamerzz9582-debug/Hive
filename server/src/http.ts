import type { ZodType } from 'zod';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function parseBody<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new HttpError(400, 'VALIDATION', msg);
  }
  return r.data;
}

export function errPayload(err: unknown): { status: number; body: Record<string, unknown> } {
  if (err instanceof HttpError) {
    return { status: err.status, body: { error: { code: err.code, message: err.message } } };
  }
  const anyErr = err as { code?: string; message?: string };
  // Map domain errors without leaking stacks.
  const code = typeof anyErr?.code === 'string' ? anyErr.code : 'INTERNAL';
  const known = [
    'NOT_FOUND',
    'CONFLICT',
    'INVALID_TRANSITION',
    'DEPENDENCIES_BLOCKED',
    'DEPENDENCY_MISSING',
    'LEASE_HELD',
    'LEASE_EXPIRED',
    'NO_LEASE',
    'TRAVERSAL',
    'BAD_PATH',
    'TOO_LARGE',
    'NOT_A_FILE',
    'INVALID_TYPE',
    'PAYLOAD_TOO_LARGE',
    'HOP_LIMIT',
    'DEAD_LETTER',
    'INVALID_TRANSITION',
    'BAD_SPEC',
    'BAD_KIND',
    'CAPABILITY_DENIED',
    'INVALID_ARGS',
    'APPROVAL_REQUIRED',
  ];
  if (known.includes(code)) {
    const status =
      code === 'NOT_FOUND'
        ? 404
        : code === 'CONFLICT' || code === 'LEASE_HELD' || code === 'APPROVAL_REQUIRED'
          ? 409
          : 400;
    return { status, body: { error: { code, message: anyErr.message ?? code } } };
  }
  return {
    status: 500,
    body: { error: { code: 'INTERNAL', message: 'internal error' } }, // no stack traces
  };
}
