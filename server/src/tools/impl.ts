import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { ToolRegistry } from './registry.js';
import {
  listWorkspace,
  readWorkspaceFile,
  writeWorkspaceFile,
  WorkspaceError,
} from '../workspace.js';
import { createTask, listTasks, transitionTask, TaskError, type TaskStatus } from '../tasks.js';
import { addMemory, searchMemory } from '../memory.js';
import { acquireLease, assertWritable, LeaseError } from '../leases.js';

const execFileP = promisify(execFile);

const GIT_TIMEOUT = 10_000;

async function git(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileP('git', args, {
      cwd: root,
      timeout: GIT_TIMEOUT,
      maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'C.UTF-8' },
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error((e.stderr || e.message || String(err)).slice(0, 500));
  }
}

export function buildRegistry(): ToolRegistry {
  const r = new ToolRegistry();

  // ── tasks ────────────────────────────────────────────────────────────
  r.register({
    name: 'task.list',
    description: 'List tasks (optionally by status).',
    capability: 'task',
    schema: z.object({ status: z.string().optional() }),
    handler: (args, ctx) => JSON.stringify(listTasks(ctx.db, { status: args.status }), null, 1),
  });

  r.register({
    name: 'task.create',
    description: 'Create a new task: {title, description?, assignedTo?, priority?}.',
    capability: 'task',
    schema: z.object({
      title: z.string().min(1).max(200),
      description: z.string().max(4000).optional(),
      assignedTo: z.string().optional(),
      priority: z.number().int().min(1).max(3).optional(),
    }),
    handler: (args, ctx) => {
      const t = createTask(ctx.db, {
        title: args.title,
        description: args.description,
        assignedTo: args.assignedTo ?? ctx.agentId,
        priority: args.priority,
        createdBy: ctx.agentId,
        provenance: `agent:${ctx.agentId}`,
      });
      ctx.emit('task.created', { taskId: t.id, title: t.title });
      return JSON.stringify(t);
    },
  });

  r.register({
    name: 'task.update',
    description:
      'Move a task through its lifecycle: {id, status: todo|doing|blocked|review|done|failed, result?}.',
    capability: 'task',
    schema: z.object({
      id: z.string(),
      status: z.enum(['todo', 'doing', 'blocked', 'review', 'done', 'failed']),
      result: z.string().max(8000).optional(),
    }),
    handler: (args, ctx) => {
      const t = transitionTask(ctx.db, args.id, args.status as TaskStatus, {
        result: args.result,
        reason: `by ${ctx.agentId}`,
      });
      ctx.emit('task.updated', { taskId: t.id, status: t.status });
      return JSON.stringify(t);
    },
  });

  // ── memory ───────────────────────────────────────────────────────────
  r.register({
    name: 'memory.search',
    description: 'Search shared project memory: {q}.',
    capability: 'memory',
    schema: z.object({ q: z.string().max(200) }),
    handler: (args, ctx) => JSON.stringify(searchMemory(ctx.db, args.q, { limit: 10 })),
  });

  r.register({
    name: 'memory.write',
    description: 'Persist a durable memory note: {title, body, tags?}.',
    capability: 'memory.write',
    schema: z.object({
      title: z.string().min(1).max(200),
      body: z.string().min(1).max(30000),
      tags: z.array(z.string().max(40)).max(10).optional(),
    }),
    handler: (args, ctx) => {
      const m = addMemory(ctx.db, {
        title: args.title,
        body: args.body,
        tags: args.tags,
        source: 'agent',
        author: ctx.agentId,
      });
      ctx.emit('memory.created', { id: m.id, title: m.title });
      return JSON.stringify(m);
    },
  });

  // ── files (workspace-scoped, lease-guarded, atomic) ──────────────────
  r.register({
    name: 'file.list',
    description: 'List files under the workspace root: {path?}.',
    capability: 'file.read',
    schema: z.object({ path: z.string().max(500).optional() }),
    handler: (args, ctx) => JSON.stringify(listWorkspace(ctx.root, args.path ?? '.'), null, 1),
  });

  r.register({
    name: 'file.read',
    description: 'Read a workspace file (≤1MB): {path}.',
    capability: 'file.read',
    schema: z.object({ path: z.string().min(1).max(500) }),
    handler: (args, ctx) => {
      const f = readWorkspaceFile(ctx.root, args.path);
      return f.content;
    },
  });

  r.register({
    name: 'file.write',
    description:
      'Atomically write a workspace file (single-writer lease enforced): {path, content}.',
    capability: 'file.write',
    schema: z.object({
      path: z.string().min(1).max(500),
      content: z.string().max(1000000),
    }),
    handler: (args, ctx) => {
      try {
        // Acquire (or refresh) the single-writer lease for this agent.
        acquireLease(ctx.db, args.path, ctx.agentId, { taskId: ctx.taskId });
        assertWritable(ctx.db, args.path, ctx.agentId);
        const res = writeWorkspaceFile(ctx.root, args.path, args.content, {
          db: ctx.db,
          agentId: ctx.agentId,
          taskId: ctx.taskId,
        });
        return `wrote ${res.bytes} bytes to ${args.path}`;
      } catch (err) {
        if (err instanceof LeaseError || err instanceof WorkspaceError) {
          throw new Error(`${err.code}: ${err.message}`);
        }
        throw err;
      }
    },
  });

  // ── git (read always; commit needs approval) ─────────────────────────
  r.register({
    name: 'git.status',
    description: 'Show git status of the workspace.',
    capability: 'git',
    schema: z.object({}),
    handler: (_a, ctx) => git(ctx.root, ['status', '--porcelain=v1', '--branch']),
  });

  r.register({
    name: 'git.diff',
    description: 'Show the current unstaged diff.',
    capability: 'git',
    schema: z.object({}),
    handler: (_a, ctx) => git(ctx.root, ['diff', '--', '.']),
  });

  r.register({
    name: 'git.commit',
    description: 'Commit workspace changes: {message}. Requires user approval.',
    capability: 'git',
    requiresApproval: true,
    destructive: false,
    schema: z.object({ message: z.string().min(1).max(500) }),
    handler: async (args, ctx) => {
      await git(ctx.root, ['add', '-A']);
      const out = await git(ctx.root, ['commit', '-m', args.message]);
      ctx.emit('git.committed', { agentId: ctx.agentId, message: args.message });
      return out;
    },
  });

  // ── shell (disabled unless operator enabled it) ──────────────────────
  r.register({
    name: 'shell',
    description:
      'Run an argument-array command in the workspace (disabled unless HIVE_ENABLE_SHELL=1). Requires user approval.',
    capability: 'shell',
    requiresApproval: true,
    destructive: true,
    enabledWhen: (ctx) => ctx.cfg.enableShell,
    schema: z.object({
      command: z.array(z.string().min(1).max(200)).min(1).max(20),
      cwd: z.string().max(500).optional(),
    }),
    handler: async (args, ctx) => {
      if (!ctx.cfg.enableShell) {
        throw new Error('shell tool disabled on this server (set HIVE_ENABLE_SHELL=1)');
      }
      const cwd = args.cwd ? args.cwd : '.';
      if (cwd.includes('..') || cwd.startsWith('/')) {
        throw new Error('cwd must stay inside the workspace');
      }
      const { stdout } = await execFileP(args.command[0], args.command.slice(1), {
        cwd: `${ctx.root}/${cwd}`,
        timeout: 15_000,
        maxBuffer: 512 * 1024,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'C.UTF-8' },
      });
      return stdout.slice(0, 20_000);
    },
  });

  return r;
}
