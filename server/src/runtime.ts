import type { Db } from './db.js';
import type { ServerConfig } from './config.js';
import type { TierARouter } from './providers/router.js';
import type { EventHub } from './events.js';
import type { ToolRegistry, ToolContext } from './tools/registry.js';
import { getAgent, transitionAgent, AgentError, type AgentRow } from './agents.js';
import {
  createTask,
  getTask,
  listTasks,
  transitionTask,
  dependenciesSatisfied,
  TaskError,
  type TaskRow,
} from './tasks.js';
import { searchMemory } from './memory.js';
import { sendMessage, deliver, listMessages, type MessageRow } from './mailbox.js';
import { sweepStaleLeases } from './leases.js';

export interface RuntimeDeps {
  db: Db;
  cfg: ServerConfig;
  router: TierARouter;
  hub: EventHub;
  registry: ToolRegistry;
  root: string;
}

export interface TurnOutcome {
  status: 'completed' | 'failed' | 'blocked' | 'waiting' | 'cancelled' | 'no_task';
  reason: string;
  taskId?: string;
  steps: number;
  route?: { providerId: string; model: string; latencyMs: number };
}

const MAX_STEPS = 8;
const STEP_DEADLINE_MS = 90_000;

/** Tasks already claimed by a running turn (crash → swept on restart). */
const activeTurns = new Set<string>();

function parseToolLine(content: string): { tool?: string; args?: unknown; final?: string } {
  const toolMatch = content.match(/TOOL:\s*(\{[\s\S]*?\})\s*$/m);
  if (toolMatch) {
    try {
      const obj = JSON.parse(toolMatch[1]) as { name?: string; args?: unknown };
      if (obj.name) return { tool: obj.name, args: obj.args ?? {} };
    } catch {
      /* fall through to FINAL */
    }
  }
  const finalMatch = content.match(/FINAL:\s*([\s\S]*)$/m);
  if (finalMatch) return { final: finalMatch[1].trim() };
  // Bare answer without protocol markers counts as final.
  if (content.trim().length > 0 && !content.includes('TOOL:')) {
    return { final: content.trim() };
  }
  return {};
}

function buildMessages(agent: AgentRow, task: TaskRow, mem: ReturnType<typeof searchMemory>): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const caps = agent.capabilities;
  const system = [
    agent.system_prompt ?? `You are ${agent.name}, a ${agent.role} agent in the HIVE office.`,
    `Capabilities: ${caps}.`,
    'Respond with EXACTLY ONE of these protocols:',
    'FINAL: <your answer to the user>',
    'TOOL: {"name":"<tool>","args":{...}}  — call exactly one tool, then continue next turn.',
    'Never claim work you have not done. If you cannot proceed, answer FINAL: with the blocker.',
  ].join('\n');
  const memBlock =
    mem.length > 0
      ? `\n\nRelevant memory:\n${mem.map((m) => `- ${m.title}: ${m.body.slice(0, 300)}`).join('\n')}`
      : '';
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `Task: ${task.title}\n${task.description ?? ''}${memBlock}`,
    },
  ];
}

/**
 * Bounded autonomous agent turn: read task → plan via Tier-A router → call
 * one permitted tool or finalize → update ledger → yield. Checks lifecycle
 * between every step; a STOPPED agent never reaches the provider.
 */
export async function runAgentTurn(
  deps: RuntimeDeps,
  agentId: string,
  opts: { taskId?: string; triggerMessage?: MessageRow; approved?: Set<string> } = {}
): Promise<TurnOutcome> {
  const emit = (type: string, payload: Record<string, unknown>) => deps.hub.publish(type, payload);
  let agent: AgentRow;
  try {
    agent = getAgent(deps.db, agentId);
  } catch (err) {
    return { status: 'failed', reason: (err as Error).message, steps: 0 };
  }
  if (agent.status === 'stopped') {
    return { status: 'cancelled', reason: 'agent is stopped', steps: 0 };
  }
  if (agent.status === 'working' || activeTurns.has(agentId)) {
    return { status: 'cancelled', reason: 'agent already working', steps: 0 };
  }

  sweepStaleLeases(deps.db);
  activeTurns.add(agentId);
  const approved = opts.approved ?? new Set<string>();
  let steps = 0;
  let lastRoute: TurnOutcome['route'];

  try {
    // Resolve the task for this turn.
    let task: TaskRow | null = null;
    if (opts.taskId) {
      task = getTask(deps.db, opts.taskId);
    } else {
      const mine = listTasks(deps.db, { assignedTo: agentId }).filter(
        (t) => (t.status === 'todo' || t.status === 'doing') && dependenciesSatisfied(deps.db, t)
      );
      task = mine[0] ?? null;
    }
    if (!task && opts.triggerMessage) {
      const body = String(
        (opts.triggerMessage.payload as { content?: string })?.content ??
          'User message'
      ).slice(0, 500);
      task = createTask(deps.db, {
        title: body.slice(0, 120),
        description: body,
        assignedTo: agentId,
        createdBy: opts.triggerMessage.sender,
        provenance: `message:${opts.triggerMessage.message_id}`,
      });
      emit('task.created', { taskId: task.id, title: task.title, from: 'message' });
    }
    if (!task) {
      transitionAgent(deps.db, agentId, 'idle', { reason: 'turn with no task' });
      return { status: 'no_task', reason: 'no assigned task', steps: 0 };
    }

    transitionAgent(deps.db, agentId, 'working', { reason: 'turn started', taskId: task.id });
    if (task.status === 'todo') {
      task = transitionTask(deps.db, task.id, 'doing', { reason: 'claimed by agent' });
      emit('task.assigned', { taskId: task.id, agentId });
    }

    const deadline = Date.now() + STEP_DEADLINE_MS;
    while (steps < MAX_STEPS && Date.now() < deadline) {
      // Cancellation check between steps — a stopped agent stops here.
      const current = getAgent(deps.db, agentId);
      if (current.status === 'stopped') {
        emit('agent.stopped', { agentId, taskId: task.id, atStep: steps });
        return { status: 'cancelled', reason: 'stopped mid-turn', taskId: task.id, steps };
      }
      task = getTask(deps.db, task.id);

      const mem = searchMemory(deps.db, task.title, { limit: 3 });
      const messages = buildMessages(current, task, mem);

      const route = await deps.router.route({
        messages,
        model: current.model === 'auto' ? undefined : current.model,
        agentId,
        taskId: task.id,
      });
      if (!route.ok) {
        // Honest failure: no provider, rejected model or upstream error —
        // the run FAILS with the real reason; never a fabricated success.
        try {
          transitionTask(deps.db, task.id, 'blocked', { reason: route.message });
        } catch {
          /* already blocked */
        }
        transitionAgent(deps.db, agentId, 'failed', {
          reason: route.message,
          taskId: task.id,
          error: route.message,
        });
        emit('agent.failed', { agentId, taskId: task.id, error: route.message });
        return {
          status: 'failed',
          reason: route.message,
          taskId: task.id,
          steps,
        };
      }
      lastRoute = { providerId: route.providerId, model: route.model, latencyMs: route.latencyMs };
      steps += 1;
      emit('agent.step', {
        agentId,
        taskId: task.id,
        step: steps,
        line: route.content.slice(0, 4000),
        route: { providerId: route.providerId, model: route.model, latencyMs: route.latencyMs },
      });

      const parsed = parseToolLine(route.content);

      if (parsed.tool) {
        const ctx: ToolContext = {
          db: deps.db,
          cfg: deps.cfg,
          root: deps.root,
          agentId,
          taskId: task.id,
          approved,
          emit,
        };
        const outcome = await deps.registry.execute(parsed.tool, parsed.args, ctx);
        if ('approvalRequired' in outcome) {
          try {
            transitionTask(deps.db, task.id, 'blocked', { reason: 'awaiting user approval' });
          } catch {
            /* already blocked */
          }
          deps.db
            .prepare('UPDATE tasks SET approval_required = 1, updated_at = ? WHERE id = ?')
            .run(new Date().toISOString(), task.id);
          transitionAgent(deps.db, agentId, 'waiting', {
            reason: `approval required for ${outcome.tool}`,
            taskId: task.id,
          });
          emit('task.blocked', { taskId: task.id, reason: `approval required: ${outcome.tool}` });
          return {
            status: 'waiting',
            reason: `approval required for ${outcome.tool}`,
            taskId: task.id,
            steps,
            route: lastRoute,
          };
        }
        const toolMsg = outcome.ok
          ? `TOOL RESULT (${parsed.tool}):\n${outcome.output.slice(0, 6000)}`
          : `TOOL ERROR (${parsed.tool}): ${outcome.error}`;
        emit('agent.step', { agentId, taskId: task.id, step: steps, line: toolMsg });
        messages.push({ role: 'user', content: toolMsg });
        // Feed the tool result back through the router next iteration by
        // persisting it as the task's running context.
        deps.db
          .prepare('UPDATE tasks SET description = ?, updated_at = ? WHERE id = ?')
          .run(
            `${task.description ?? ''}\n\n${toolMsg}`.slice(-12_000),
            new Date().toISOString(),
            task.id
          );
        continue;
      }

      if (parsed.final !== undefined) {
        const doneTask = transitionTask(deps.db, task.id, 'done', {
          result: parsed.final.slice(0, 8000),
          reason: 'agent finalized',
        });
        emit('task.completed', { taskId: doneTask.id, agentId });
        // Reply to the originating message if any.
        if (opts.triggerMessage) {
          const reply = sendMessage(deps.db, {
            sender: agentId,
            recipient: opts.triggerMessage.sender,
            type: 'done',
            taskId: task.id,
            correlationId: opts.triggerMessage.message_id,
            hops: opts.triggerMessage.hops + 1,
            payload: { content: parsed.final.slice(0, 8000) },
          });
          deliver(reply.row.message_id, deps.db);
          emit('message.delivered', { messageId: reply.row.message_id });
        }
        transitionAgent(deps.db, agentId, 'completed', { reason: 'task done', taskId: task.id });
        transitionAgent(deps.db, agentId, 'idle', { reason: 'settled after completion' });
        return {
          status: 'completed',
          reason: 'final answer recorded',
          taskId: task.id,
          steps,
          route: lastRoute,
        };
      }

      // Neither protocol nor text — nudge once by treating content as final-less.
      break;
    }

    const reason = steps >= MAX_STEPS ? 'step budget exhausted' : 'step deadline reached';
    try {
      transitionTask(deps.db, task.id, 'blocked', { reason });
    } catch {
      /* keep state */
    }
    transitionAgent(deps.db, agentId, 'blocked', { reason, taskId: task.id });
    emit('agent.failed', { agentId, taskId: task.id, error: reason });
    return { status: 'blocked', reason, taskId: task.id, steps, route: lastRoute };
  } catch (err) {
    const message =
      err instanceof TaskError || err instanceof AgentError ? err.message : String(err);
    try {
      transitionAgent(deps.db, agentId, 'failed', { reason: message, error: message });
    } catch {
      /* status may be illegal — leave as-is */
    }
    emit('agent.failed', { agentId, error: message });
    return { status: 'failed', reason: message, steps };
  } finally {
    activeTurns.delete(agentId);
  }
}
