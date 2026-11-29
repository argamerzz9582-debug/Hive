import type { Db } from './db.js';
import type { TierARouter } from './providers/router.js';
import type { EventHub } from './events.js';
import { createTask, type TaskRow } from './tasks.js';
import { listAgents, type AgentRow } from './agents.js';

export interface MichaelDeps {
  db: Db;
  router: TierARouter;
  hub: EventHub;
}

export interface PlanItem {
  title: string;
  description?: string;
  assigneeRole?: string;
  dependsOn?: number[];
  priority?: number;
}

export interface GoalResult {
  goal: string;
  tasks: TaskRow[];
  unassigned: string[];
}

const MAX_PLAN_TASKS = 5;

function extractJsonArray(text: string): PlanItem[] {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('no JSON array in model response');
  const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
  if (!Array.isArray(parsed)) throw new Error('plan is not an array');
  return parsed
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      title: String(x.title ?? '').slice(0, 200),
      description: x.description ? String(x.description).slice(0, 4000) : undefined,
      assigneeRole: x.assigneeRole ? String(x.assigneeRole).slice(0, 60) : undefined,
      dependsOn: Array.isArray(x.dependsOn)
        ? x.dependsOn.filter((n): n is number => typeof n === 'number')
        : undefined,
      priority:
        typeof x.priority === 'number' && x.priority >= 1 && x.priority <= 3
          ? x.priority
          : undefined,
    }))
    .filter((x) => x.title.length > 0)
    .slice(0, MAX_PLAN_TASKS);
}

let running = false;

/**
 * Michael (supervisor): decompose a user goal into a bounded plan of tasks,
 * assign them to matching idle agents and persist everything to the ledger.
 * Honesty rules: if the router/plan fails, the goal errors out — Michael
 * never fabricates completed work.
 */
export async function submitGoal(
  deps: MichaelDeps,
  goal: string,
  opts: { createdBy?: string } = {}
): Promise<GoalResult> {
  if (running) throw new Error('a goal is already being planned');
  running = true;
  try {
    const agents = listAgents(deps.db).filter((a) => a.status !== 'stopped');
    const route = await deps.router.route({
      messages: [
        {
          role: 'system',
          content:
            'You are Michael, the HIVE supervisor. Decompose the user goal into at most ' +
            `${MAX_PLAN_TASKS} independent-enough tasks. Reply with ONLY a JSON array: ` +
            '[{"title": str, "description": str, "assigneeRole": str, "dependsOn": [indices], "priority": 1-3}]. ' +
            `Available roles: ${[...new Set(agents.map((a) => a.role))].join(', ') || 'none yet'}.`,
        },
        { role: 'user', content: goal.slice(0, 4000) },
      ],
      policy: 'anonymous_first',
    });
    if (!route.ok) {
      throw new Error(`planning unavailable: ${route.message}`);
    }
    const plan = extractJsonArray(route.content);
    if (plan.length === 0) throw new Error('planner returned an empty plan');

    const created: TaskRow[] = [];
    const idByIndex: string[] = [];
    const unassigned: string[] = [];

    // First pass: create tasks (no deps) so ids exist.
    for (const item of plan) {
      const t = createTask(deps.db, {
        title: item.title,
        description: item.description,
        priority: item.priority,
        createdBy: opts.createdBy ?? 'michael',
        provenance: 'michael',
      });
      idByIndex.push(t.id);
      created.push(t);
      deps.hub.publish('task.created', { taskId: t.id, title: t.title, by: 'michael' });
    }
    // Second pass: dependencies + assignment (role match, prefer idle agents).
    for (const [i, item] of plan.entries()) {
      const depsIdx = (item.dependsOn ?? []).filter((d) => d >= 0 && d < idByIndex.length && d !== i);
      let assignee: AgentRow | undefined;
      if (item.assigneeRole) {
        const matches = agents.filter((a) => a.role.toLowerCase() === item.assigneeRole!.toLowerCase());
        assignee = matches.find((a) => a.status === 'idle') ?? matches[0];
      } else {
        assignee = agents.find((a) => a.status === 'idle');
      }
      if (depsIdx.length > 0 || assignee) {
        const t = created[i];
        deps.db
          .prepare(
            'UPDATE tasks SET depends_on = ?, assigned_to = ?, updated_at = ? WHERE id = ? AND version = ?'
          )
          .run(
            JSON.stringify(depsIdx.map((d) => idByIndex[d])),
            assignee?.id ?? null,
            new Date().toISOString(),
            t.id,
            t.version
          );
        created[i] = { ...t, depends_on: JSON.stringify(depsIdx.map((d) => idByIndex[d])), assigned_to: assignee?.id ?? null };
      }
      if (!assignee) unassigned.push(idByIndex[i]);
      deps.hub.publish('task.assigned', {
        taskId: idByIndex[i],
        agentId: assignee?.id ?? null,
      });
    }
    return { goal, tasks: created, unassigned };
  } finally {
    running = false;
  }
}
