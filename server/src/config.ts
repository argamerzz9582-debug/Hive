import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  token: string;
  dataDir: string;
  workspaceRoot: string;
  allowOrigin: string;
  /** Test-only: allow http + loopback upstreams (never set in production). */
  allowLocalUpstream: boolean;
  /** Shell tool stays disabled unless explicitly enabled. */
  enableShell: boolean;
  approvedHosts: Set<string>;
  discoveryHosts: Set<string>;
}

const DEFAULT_APPROVED = [
  'text.pollinations.ai',
  'oai.endpoints.kepler.ai.cloud.ovh.net',
  'ai-gateway.kilo.ai',
  'oai.aihorde.net',
];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = path.resolve(env.HIVE_DATA_DIR ?? './hive-data');
  fs.mkdirSync(dataDir, { recursive: true });

  let token = env.HIVE_TOKEN ?? '';
  if (!token) {
    // Ephemeral token for first-run convenience; set HIVE_TOKEN to persist.
    token = crypto.randomBytes(24).toString('hex');
    if (env.HIVE_DEV !== '1') {
      console.warn(
        `[hive] HIVE_TOKEN not set — generated an ephemeral token for this run:\n` +
          `         ${token}\n` +
          `         Set HIVE_TOKEN in the environment for a stable login.`
      );
    }
  }

  return {
    port: Number(env.PORT ?? 8787),
    host: env.HIVE_HOST ?? '0.0.0.0',
    token,
    dataDir,
    workspaceRoot: path.resolve(env.HIVE_WORKSPACE ?? path.join(dataDir, 'workspace')),
    allowOrigin: env.HIVE_ALLOW_ORIGIN ?? '*',
    allowLocalUpstream: env.HIVE_ALLOW_LOCAL_UPSTREAM === '1',
    enableShell: env.HIVE_ENABLE_SHELL === '1',
    approvedHosts: new Set(
      (env.HIVE_APPROVED_HOSTS ?? DEFAULT_APPROVED.join(','))
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    ),
    discoveryHosts: new Set(['api.github.com']),
  };
}
