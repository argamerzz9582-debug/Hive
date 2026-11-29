import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { loadConfig, type ServerConfig } from '../src/config.js';
import { EventHub } from '../src/events.js';
import { TierARouter } from '../src/providers/router.js';
import { seedCatalog } from '../src/providers/catalog.js';
import { buildRegistry } from '../src/tools/impl.js';
import type { AppContext } from '../src/context.js';

export interface TestCtx extends AppContext {
  dir: string;
}

export function tmpDir(prefix = 'hive-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function testEnv(dir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HIVE_TOKEN: 'test-token',
    HIVE_DATA_DIR: path.join(dir, 'data'),
    HIVE_WORKSPACE: path.join(dir, 'workspace'),
    HIVE_DEV: '1',
    ...extra,
  };
}

export function makeCtx(extraEnv: Record<string, string> = {}): TestCtx {
  const dir = tmpDir();
  const cfg: ServerConfig = loadConfig(testEnv(dir, extraEnv));
  const db = openDb(cfg.dataDir);
  seedCatalog(db);
  const hub = new EventHub(db);
  const router = new TierARouter({ db, cfg });
  const registry = buildRegistry();
  fs.mkdirSync(cfg.workspaceRoot, { recursive: true });
  return { db, cfg, hub, router, registry, root: cfg.workspaceRoot, dir };
}

export function markVerified(db: Db, id: string, models: string[] = ['test-model']): void {
  db.prepare(
    "UPDATE providers SET eligibility = 'VERIFIED_TIER_A', enabled = 1, last_success_at = ?, last_checked_at = ? WHERE id = ?"
  ).run(new Date().toISOString(), new Date().toISOString(), id);
  for (const m of models) {
    db.prepare(
      'INSERT OR REPLACE INTO provider_models(provider_id, model_id, display_name, last_seen_at) VALUES (?,?,?,?)'
    ).run(id, m, m, new Date().toISOString());
  }
}

export function closeCtx(ctx: TestCtx): void {
  try {
    ctx.db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(ctx.dir, { recursive: true, force: true });
}
