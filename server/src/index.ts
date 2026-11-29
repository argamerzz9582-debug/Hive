import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { EventHub } from './events.js';
import { TierARouter } from './providers/router.js';
import { seedCatalog } from './providers/catalog.js';
import { buildRegistry } from './tools/impl.js';
import { buildApp } from './app.js';
import { attachWs } from './ws.js';
import { startScheduler } from './scheduler.js';
import { ensureWorkspace } from './workspace.js';
import type { AppContext } from './context.js';
import { HIVE_VERSION } from './routes/system.js';

async function main(): Promise<void> {
  const cfg = loadConfig();
  const db = openDb(cfg.dataDir);
  seedCatalog(db);
  ensureWorkspace(cfg.workspaceRoot);

  const hub = new EventHub(db);
  const router = new TierARouter({
    db,
    cfg,
    emit: (type, payload) => hub.publish(type, payload),
  });
  const registry = buildRegistry();

  const ctx: AppContext = { db, cfg, hub, router, registry, root: cfg.workspaceRoot };

  const app = buildApp(ctx);
  attachWs(app, ctx);
  const stopScheduler = startScheduler(db, hub);

  await app.listen({ port: cfg.port, host: cfg.host });
  console.log(`[hive] server v${HIVE_VERSION} listening on http://${cfg.host}:${cfg.port}`);
  console.log(`[hive] data: ${cfg.dataDir}`);
  console.log(`[hive] workspace: ${cfg.workspaceRoot}`);
  console.log(`[hive] shell tool: ${cfg.enableShell ? 'ENABLED' : 'disabled (default)'}`);

  const shutdown = async () => {
    stopScheduler();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[hive] fatal:', err);
  process.exit(1);
});
