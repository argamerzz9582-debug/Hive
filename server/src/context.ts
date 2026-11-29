import type { Db } from './db.js';
import type { ServerConfig } from './config.js';
import type { EventHub } from './events.js';
import type { TierARouter } from './providers/router.js';
import type { ToolRegistry } from './tools/registry.js';

export interface AppContext {
  db: Db;
  cfg: ServerConfig;
  hub: EventHub;
  router: TierARouter;
  registry: ToolRegistry;
  root: string;
}
