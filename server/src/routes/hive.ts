import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError, parseBody } from '../http.js';
import {
  createAgent,
  getAgent,
  listAgents,
  transitionAgent,
  updateAgent,
  agentHistory,
} from '../agents.js';
import {
  createTask,
  getTask,
  listTasks,
  transitionTask,
  type TaskStatus,
} from '../tasks.js';
import {
  sendMessage,
  deliver,
  ack,
  listMessages,
} from '../mailbox.js';
import { addMemory, searchMemory, deleteMemory } from '../memory.js';
import { acquireLease, heartbeatLease, releaseLease, sweepStaleLeases } from '../leases.js';
import { listWorkspace, readWorkspaceFile, writeWorkspaceFile, WorkspaceError } from '../workspace.js';
import { runAgentTurn } from '../runtime.js';
import { submitGoal } from '../michael.js';

const TASK_STATUSES = ['todo', 'doing', 'blocked', 'review', 'done', 'failed'] as const;

/** Server-side model eligibility: only VERIFIED_TIER_A ids are accepted. */
function validateModel(ctx: AppContext, model: string): void {
  if (model === 'auto') return;
  const verified = ctx.router
    .verifiedPool()
    .map((p) => p.id);
  const bare = model.split(':')[0];
  if (verified.includes(model) || verified.includes(bare)) {
    // provider pin (optionally with :model suffix)
    if (model.includes(':')) {
      const [pid, mid] = model.split(':', 2);
      const rows = ctx.db
        .prepare('SELECT model_id FROM provider_models WHERE provider_id = ?')
        .all(pid) as Array<{ model_id: string }>;
      if (rows.length > 0 && !rows.some((r) => r.model_id === mid)) {
        throw new HttpError(400, 'INELIGIBLE_MODEL', `model "${mid}" is not verified for ${pid}`);
      }
    }
    return;
  }
  const row = ctx.db
    .prepare(
      `SELECT pm.model_id FROM provider_models pm
       JOIN providers p ON p.id = pm.provider_id
       WHERE pm.model_id = ? AND p.eligibility = 'VERIFIED_TIER_A' AND p.enabled = 1`
    )
    .get(model);
  if (row) return;
  throw new HttpError(
    400,
    'INELIGIBLE_MODEL',
    `model "${model}" is not in the VERIFIED_TIER_A registry`
  );
}

function approvedSet(ctx: AppContext): Set<string> {
  const rows = ctx.db
    .prepare("SELECT key FROM settings_kv WHERE key LIKE 'approval:%'")
    .all() as Array<{ key: string }>;
  return new Set(rows.map((r) => r.key.slice('approval:'.length)));
}

export function registerHiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ── tasks ────────────────────────────────────────────────────────────
  app.get('/tasks', async (req) => {
    const q = req.query as { status?: string; assignedTo?: string };
    return { tasks: listTasks(ctx.db, q) };
  });

  app.get('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    return { task: getTask(ctx.db, id) };
  });

  app.post('/tasks', async (req) => {
    const body = parseBody(
      z.object({
        title: z.string().min(1).max(200),
        description: z.string().max(8000).optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.number().int().min(1).max(3).optional(),
        dependsOn: z.array(z.string()).max(10).optional(),
        assignedTo: z.string().max(60).nullable().optional(),
        dueAt: z.string().max(40).nullable().optional(),
      }),
      req.body
    );
    const task = createTask(ctx.db, {
      ...body,
      assignedTo: body.assignedTo ?? null,
      createdBy: 'user',
      dueAt: body.dueAt ?? null,
      provenance: 'user',
    });
    ctx.hub.publish('task.created', { taskId: task.id, title: task.title });
    if (task.assigned_to) {
      ctx.hub.publish('task.assigned', { taskId: task.id, agentId: task.assigned_to });
    }
    return { task };
  });

  app.patch('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = parseBody(
      z.object({
        status: z.enum(TASK_STATUSES).optional(),
        expectedVersion: z.number().int().optional(),
        result: z.string().max(8000).optional(),
        assignedTo: z.string().max(60).nullable().optional(),
        priority: z.number().int().min(1).max(3).optional(),
      }),
      req.body ?? {}
    );
    let task = getTask(ctx.db, id);
    if (body.priority !== undefined) {
      ctx.db
        .prepare('UPDATE tasks SET priority = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(body.priority, new Date().toISOString(), id);
      task = getTask(ctx.db, id);
    }
    if (body.assignedTo !== undefined) {
      if (body.assignedTo) getAgent(ctx.db, body.assignedTo);
      ctx.db
        .prepare('UPDATE tasks SET assigned_to = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(body.assignedTo, new Date().toISOString(), id);
      task = getTask(ctx.db, id);
      ctx.hub.publish('task.assigned', { taskId: id, agentId: body.assignedTo });
    }
    if (body.status) {
      task = transitionTask(ctx.db, id, body.status as TaskStatus, {
        expectedVersion: body.expectedVersion,
        result: body.result,
        reason: 'user update',
      });
      ctx.hub.publish('task.updated', { taskId: id, status: task.status });
    }
    return { task };
  });

  app.post('/tasks/:id/approve', async (req) => {
    const { id } = req.params as { id: string };
    const task = getTask(ctx.db, id);
    ctx.db
      .prepare(
        `INSERT INTO settings_kv(key, value) VALUES(?, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'`
      )
      .run(`approval:${id}`);
    let out = task;
    if (task.status === 'review') {
      out = transitionTask(ctx.db, id, 'done', { reason: 'approved by user' });
      ctx.hub.publish('task.updated', { taskId: id, status: out.status });
    }
    ctx.hub.publish('task.approved', { taskId: id });
    return { taskId: id, approved: true, task: out };
  });

  app.delete('/tasks/:id/approve', async (req) => {
    const { id } = req.params as { id: string };
    ctx.db.prepare("DELETE FROM settings_kv WHERE key = ?").run(`approval:${id}`);
    return { taskId: id, approved: false };
  });

  // ── agents ───────────────────────────────────────────────────────────
  app.get('/agents', async () => ({
    agents: listAgents(ctx.db).map((a) => ({
      ...a,
      capabilities: JSON.parse(a.capabilities || '[]') as string[],
    })),
  }));

  app.get('/agents/:id', async (req) => {
    const { id } = req.params as { id: string };
    const agent = getAgent(ctx.db, id);
    const tasks = listTasks(ctx.db, { assignedTo: id });
    const routing = ctx.db
      .prepare('SELECT * FROM routing_events WHERE agent_id = ? ORDER BY id DESC LIMIT 10')
      .all(id);
    return {
      agent: { ...agent, capabilities: JSON.parse(agent.capabilities || '[]') },
      history: agentHistory(ctx.db, id),
      tasks,
      recentRoutes: routing,
      lastError: agent.last_error,
    };
  });

  app.post('/agents', async (req) => {
    const body = parseBody(
      z.object({
        name: z.string().min(1).max(60),
        role: z.string().min(1).max(60),
        engine: z.string().max(40).optional(),
        model: z.string().max(120).optional(),
        systemPrompt: z.string().max(4000).optional(),
        capabilities: z.array(z.string().max(40)).max(12).optional(),
      }),
      req.body
    );
    const model = body.model ?? 'auto';
    validateModel(ctx, model);
    const agent = createAgent(ctx.db, { ...body, model });
    ctx.hub.publish('agent.created', { agentId: agent.id, name: agent.name, role: agent.role });
    return { agent: { ...agent, capabilities: JSON.parse(agent.capabilities) } };
  });

  app.patch('/agents/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = parseBody(
      z.object({
        name: z.string().min(1).max(60).optional(),
        model: z.string().max(120).optional(),
        systemPrompt: z.string().max(4000).optional(),
      }),
      req.body ?? {}
    );
    if (body.model !== undefined) validateModel(ctx, body.model);
    const agent = updateAgent(ctx.db, id, body);
    ctx.hub.publish('agent.updated', { agentId: id, model: agent.model, name: agent.name });
    return { agent: { ...agent, capabilities: JSON.parse(agent.capabilities) } };
  });

  app.post('/agents/:id/stop', async (req) => {
    const { id } = req.params as { id: string };
    const agent = transitionAgent(ctx.db, id, 'stopped', { reason: 'user stop' });
    ctx.hub.publish('agent.stopped', { agentId: id });
    return { agent };
  });

  app.post('/agents/:id/start', async (req) => {
    const { id } = req.params as { id: string };
    const agent = transitionAgent(ctx.db, id, 'idle', { reason: 'user start' });
    ctx.hub.publish('agent.updated', { agentId: id, status: agent.status });
    return { agent };
  });

  // Run a bounded turn (optionally from a user message). Awaited so the
  // caller gets the real outcome; the WS stream carries step events.
  app.post('/agents/:id/run', async (req) => {
    const { id } = req.params as { id: string };
    const body = parseBody(
      z.object({
        message: z.string().max(4000).optional(),
        taskId: z.string().max(60).optional(),
      }),
      req.body ?? {}
    );
    let trigger;
    if (body.message) {
      const sent = sendMessage(ctx.db, {
        sender: 'user',
        recipient: id,
        type: 'request',
        taskId: body.taskId,
        payload: { content: body.message },
      });
      deliver(sent.row.message_id, ctx.db);
      ctx.hub.publish('message.delivered', { messageId: sent.row.message_id });
      trigger = sent.row;
    }
    const outcome = await runAgentTurn(
      {
        db: ctx.db,
        cfg: ctx.cfg,
        router: ctx.router,
        hub: ctx.hub,
        registry: ctx.registry,
        root: ctx.root,
      },
      id,
      { taskId: body.taskId, triggerMessage: trigger, approved: approvedSet(ctx) }
    );
    return { outcome };
  });

  app.get('/agents/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    return {
      messages: [
        ...listMessages(ctx.db, { recipient: id }),
        ...listMessages(ctx.db, { sender: id }),
      ].slice(0, 100),
    };
  });

  // ── mailbox ──────────────────────────────────────────────────────────
  app.get('/messages', async (req) => {
    const q = req.query as { recipient?: string; sender?: string; status?: string; taskId?: string };
    return { messages: listMessages(ctx.db, q) };
  });

  app.post('/messages', async (req) => {
    const body = parseBody(
      z.object({
        messageId: z.string().max(120).optional(),
        sender: z.string().min(1).max(60),
        recipient: z.string().min(1).max(60),
        type: z.enum(['request', 'inform', 'propose', 'query', 'agree', 'refuse', 'done']),
        taskId: z.string().max(60).optional(),
        correlationId: z.string().max(120).optional(),
        hops: z.number().int().min(0).max(10).optional(),
        payload: z.record(z.string(), z.unknown()),
      }),
      req.body
    );
    const { row, duplicate } = sendMessage(ctx.db, body);
    if (!duplicate) {
      deliver(row.message_id, ctx.db);
      ctx.hub.publish('message.delivered', { messageId: row.message_id });
    }
    return { message: row, duplicate };
  });

  app.post('/messages/:messageId/ack', async (req) => {
    const { messageId } = req.params as { messageId: string };
    const row = ack(messageId, ctx.db);
    ctx.hub.publish('message.acknowledged', { messageId });
    return { message: row };
  });

  // ── memory ───────────────────────────────────────────────────────────
  app.get('/memory', async (req) => {
    const q = req.query as { q?: string; scope?: string; limit?: string };
    return {
      entries: searchMemory(ctx.db, q.q ?? '', {
        scope: q.scope,
        limit: q.limit ? Number(q.limit) : undefined,
      }),
    };
  });

  app.post('/memory', async (req) => {
    const body = parseBody(
      z.object({
        title: z.string().min(1).max(200),
        body: z.string().min(1).max(30000),
        scope: z.string().max(40).optional(),
        tags: z.array(z.string().max(40)).max(10).optional(),
        author: z.string().max(60).optional(),
      }),
      req.body
    );
    const entry = addMemory(ctx.db, { ...body, source: 'user', author: body.author ?? 'user' });
    ctx.hub.publish('memory.created', { id: entry.id, title: entry.title });
    return { entry };
  });

  app.delete('/memory/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ok = deleteMemory(ctx.db, id);
    if (!ok) {
      const err = new Error(`memory not found: ${id}`) as Error & { code?: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    return { deleted: id };
  });

  // ── files (workspace-scoped) ─────────────────────────────────────────
  app.get('/files', async (req) => {
    const q = req.query as { path?: string };
    return { entries: listWorkspace(ctx.root, q.path ?? '.') };
  });

  app.get('/files/content', async (req) => {
    const q = req.query as { path?: string };
    if (!q.path) throw new HttpError(400, 'BAD_PATH', 'path required');
    const f = readWorkspaceFile(ctx.root, q.path);
    return f;
  });

  app.put('/files/content', async (req) => {
    const body = parseBody(
      z.object({ path: z.string().min(1).max(500), content: z.string().max(1000000) }),
      req.body
    );
    try {
      const res = writeWorkspaceFile(ctx.root, body.path, body.content, {
        db: ctx.db,
        agentId: 'user',
      });
      ctx.hub.publish('file.changed', { path: body.path, by: 'user', bytes: res.bytes });
      return res;
    } catch (err) {
      if (err instanceof WorkspaceError) throw new HttpError(400, err.code, err.message);
      throw err;
    }
  });

  // ── leases ───────────────────────────────────────────────────────────
  app.get('/leases', async () => {
    sweepStaleLeases(ctx.db);
    return { leases: ctx.db.prepare('SELECT * FROM file_leases').all() };
  });

  app.post('/leases', async (req) => {
    const body = parseBody(
      z.object({
        path: z.string().min(1).max(500),
        agentId: z.string().min(1).max(60),
        taskId: z.string().max(60).optional(),
        ttlMs: z.number().int().min(5000).max(300000).optional(),
      }),
      req.body
    );
    const lease = acquireLease(ctx.db, body.path, body.agentId, {
      taskId: body.taskId,
      ttlMs: body.ttlMs,
    });
    return { lease };
  });

  app.post('/leases/heartbeat', async (req) => {
    const body = parseBody(
      z.object({ path: z.string().min(1).max(500), agentId: z.string().min(1).max(60) }),
      req.body
    );
    return { lease: heartbeatLease(ctx.db, body.path, body.agentId) };
  });

  app.post('/leases/release', async (req) => {
    const body = parseBody(
      z.object({ path: z.string().min(1).max(500), agentId: z.string().min(1).max(60) }),
      req.body
    );
    return { released: releaseLease(ctx.db, body.path, body.agentId) };
  });

  // ── Michael supervisor ───────────────────────────────────────────────
  app.post('/michael/goal', async (req, reply) => {
    const body = parseBody(z.object({ goal: z.string().min(3).max(4000) }), req.body);
    try {
      const result = await submitGoal(
        { db: ctx.db, router: ctx.router, hub: ctx.hub },
        body.goal
      );
      return result;
    } catch (err) {
      reply.code(502);
      return {
        error: {
          code: 'PLANNING_UNAVAILABLE',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  });
}
