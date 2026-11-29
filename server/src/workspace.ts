import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db.js';
import { nowIso } from './db.js';

export class WorkspaceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MAX_FILE_BYTES = 1024 * 1024; // 1MB for UI edits

/**
 * Resolve a user-supplied relative path against the workspace root.
 * Rejects traversal, absolute paths and symlink escapes.
 */
export function resolveSafe(root: string, rel: string): string {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new WorkspaceError('BAD_PATH', 'path required');
  }
  if (path.isAbsolute(rel) || rel.includes('\0')) {
    throw new WorkspaceError('BAD_PATH', 'absolute or invalid path');
  }
  const normalized = path.normalize(rel);
  if (normalized.startsWith('..')) {
    throw new WorkspaceError('TRAVERSAL', 'path escapes workspace root');
  }
  const full = path.resolve(root, normalized);
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
    throw new WorkspaceError('TRAVERSAL', 'path escapes workspace root');
  }
  // symlink escape check on existing paths
  try {
    const real = fs.realpathSync(full);
    const realRoot = fs.realpathSync(rootResolved);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new WorkspaceError('TRAVERSAL', 'symlink escapes workspace root');
    }
  } catch (err) {
    if (err instanceof WorkspaceError) throw err;
    // path may not exist yet — parent check
    const parent = path.dirname(full);
    try {
      const realParent = fs.realpathSync(parent);
      const realRoot = fs.realpathSync(rootResolved);
      if (!realParent.startsWith(realRoot)) {
        throw new WorkspaceError('TRAVERSAL', 'parent escapes workspace root');
      }
    } catch (err2) {
      if (err2 instanceof WorkspaceError) throw err2;
      // parent doesn't exist either — fine, write will fail later with ENOENT
    }
  }
  return full;
}

export function ensureWorkspace(root: string): void {
  fs.mkdirSync(root, { recursive: true });
}

export function listWorkspace(root: string, rel = '.'): Array<{
  path: string;
  name: string;
  type: 'file' | 'dir';
  size?: number;
  mtime: string;
}> {
  const full = rel === '.' ? path.resolve(root) : resolveSafe(root, rel);
  const entries = fs.readdirSync(full, { withFileTypes: true });
  return entries
    .filter((e) => !e.name.startsWith('.'))
    .map((e) => {
      const childRel = rel === '.' ? e.name : path.posix.join(rel.replace(/\\/g, '/'), e.name);
      const stat = fs.statSync(path.join(full, e.name));
      return {
        path: childRel,
        name: e.name,
        type: e.isDirectory() ? ('dir' as const) : ('file' as const),
        size: e.isFile() ? stat.size : undefined,
        mtime: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

export function readWorkspaceFile(root: string, rel: string): { content: string; size: number } {
  const full = resolveSafe(root, rel);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new WorkspaceError('NOT_A_FILE', 'not a file');
  if (stat.size > MAX_FILE_BYTES) throw new WorkspaceError('TOO_LARGE', 'file exceeds 1MB');
  return { content: fs.readFileSync(full, 'utf8'), size: stat.size };
}

/** Atomic write: temp file in the same directory + rename. */
export function writeWorkspaceFile(
  root: string,
  rel: string,
  content: string,
  meta: { db?: Db; agentId?: string; taskId?: string } = {}
): { bytes: number } {
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new WorkspaceError('TOO_LARGE', 'content exceeds 1MB');
  }
  const full = resolveSafe(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, full);
  const bytes = Buffer.byteLength(content, 'utf8');
  if (meta.db) {
    meta.db
      .prepare(
        'INSERT INTO file_changes(path, agent_id, task_id, action, bytes, at) VALUES (?,?,?,?,?,?)'
      )
      .run(rel, meta.agentId ?? null, meta.taskId ?? null, 'write', bytes, nowIso());
  }
  return { bytes };
}
