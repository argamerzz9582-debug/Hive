import type { ZodType } from 'zod';
import type { Db } from '../db.js';
import type { ServerConfig } from '../config.js';

export interface ToolContext {
  db: Db;
  cfg: ServerConfig;
  root: string;
  agentId: string;
  taskId?: string;
  /** Task ids the user explicitly approved (approval gate). */
  approved: Set<string>;
  emit: (type: string, payload: Record<string, unknown>) => void;
}

export type ToolOutcome =
  | { ok: true; output: string }
  | { ok: false; error: string; code: string }
  | { ok: false; approvalRequired: true; tool: string };

export interface ToolDef {
  name: string;
  description: string;
  capability: string;
  schema: ZodType;
  destructive?: boolean;
  requiresApproval?: boolean;
  /** Availability gate checked before the approval prompt (e.g. shell off). */
  enabledWhen?: (ctx: ToolContext) => boolean;
  handler: (args: any, ctx: ToolContext) => string | Promise<string>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDef>();

  register(def: ToolDef): void {
    if (this.tools.has(def.name)) throw new Error(`tool already registered: ${def.name}`);
    this.tools.set(def.name, def);
  }

  get(name: string): ToolDef | undefined {
    return this.tools.get(name);
  }

  list(): ToolDef[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Prompt-facing summary (name + description + required capability). */
  describeForPrompt(): string {
    return this.list()
      .map(
        (t) =>
          `- ${t.name} [cap:${t.capability}${t.requiresApproval ? ', needs approval' : ''}]: ${t.description}`
      )
      .join('\n');
  }

  async execute(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
    const tool = this.tools.get(name);
    if (!tool) return { ok: false, code: 'UNKNOWN_TOOL', error: `unknown tool: ${name}` };

    const caps = safeCaps(ctx);
    if (!caps.includes('all') && !caps.includes(tool.capability)) {
      ctx.emit('tool.failed', { agentId: ctx.agentId, tool: name, error: 'capability denied' });
      return { ok: false, code: 'CAPABILITY_DENIED', error: `agent lacks capability ${tool.capability}` };
    }

    if (tool.enabledWhen && !tool.enabledWhen(ctx)) {
      const msg = `${tool.name} is disabled on this server`;
      ctx.emit('tool.failed', { agentId: ctx.agentId, tool: name, error: msg });
      return { ok: false, code: 'TOOL_ERROR', error: msg };
    }

    const parsed = tool.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      ctx.emit('tool.failed', { agentId: ctx.agentId, tool: name, error: `invalid args: ${msg}` });
      return { ok: false, code: 'INVALID_ARGS', error: `invalid arguments: ${msg}` };
    }

    if (tool.requiresApproval && !isApproved(ctx, tool, parsed.data)) {
      return { ok: false, approvalRequired: true, tool: name };
    }

    ctx.emit('tool.started', { agentId: ctx.agentId, tool: name, taskId: ctx.taskId });
    try {
      const output = await tool.handler(parsed.data, ctx);
      ctx.emit('tool.completed', { agentId: ctx.agentId, tool: name, taskId: ctx.taskId });
      return { ok: true, output };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.emit('tool.failed', { agentId: ctx.agentId, tool: name, error: message });
      return { ok: false, code: 'TOOL_ERROR', error: message };
    }
  }
}

function safeCaps(ctx: ToolContext): string[] {
  const row = ctx.db.prepare('SELECT capabilities FROM agents WHERE id = ?').get(ctx.agentId) as
    | { capabilities: string }
    | undefined;
  try {
    const v = JSON.parse(row?.capabilities ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function isApproved(ctx: ToolContext, tool: ToolDef, args: unknown): boolean {
  if (!tool.requiresApproval) return true;
  const taskId = ctx.taskId ?? (args as { taskId?: string })?.taskId;
  return !!taskId && ctx.approved.has(taskId);
}
