import type { Db } from '../db.js';
import { nowIso } from '../db.js';
import type { ServerConfig } from '../config.js';

/**
 * Repository-driven discovery (PART 6A): reads a public README over the
 * GitHub API and extracts endpoint-shaped URLs as NEEDS_REVIEW candidates.
 * Nothing here is ever activated automatically — activation requires a
 * separate live probe via /api/providers/verify.
 */

async function fetchReadme(cfg: ServerConfig, repo: string): Promise<string> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('repo must be owner/name');
  }
  const host = 'api.github.com';
  if (!cfg.discoveryHosts.has(host)) throw new Error('discovery host not allowed');
  const res = await fetch(`https://api.github.com/repos/${repo}/readme`, {
    headers: {
      accept: 'application/vnd.github.raw+json',
      'user-agent': 'hive-discovery',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`readme fetch failed: ${res.status}`);
  return await res.text();
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
const HINT_RE =
  /(\/v1\b|\/api\b|\/chat\/completions|pollinations|aihorde|kilo\.ai|kepler|openrouter|gateway)/i;

export function extractCandidateEndpoints(markdown: string): Array<{
  endpoint: string;
  section: string;
}> {
  const lines = markdown.split('\n');
  let section = 'root';
  const seen = new Set<string>();
  const out: Array<{ endpoint: string; section: string }> = [];
  for (const line of lines) {
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) {
      section = h[1].trim().slice(0, 80);
      continue;
    }
    if (!HINT_RE.test(line)) continue;
    const urls = line.match(URL_RE) ?? [];
    for (const raw of urls) {
      const clean = raw.replace(/[.,;:]+$/, '');
      let u: URL;
      try {
        u = new URL(clean);
      } catch {
        continue;
      }
      if (u.hostname === 'github.com' || u.hostname === 'raw.githubusercontent.com') continue;
      if (u.hostname === 'api.github.com') continue;
      // origin + first path segment as canonical identity
      const key = `${u.origin}${u.pathname.split('/').slice(0, 2).join('/')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ endpoint: u.origin, section });
    }
  }
  return out;
}

export async function discoverFromRepo(
  db: Db,
  cfg: ServerConfig,
  repo: string
): Promise<{ added: number; candidates: Array<{ endpoint: string; section: string }> }> {
  const md = await fetchReadme(cfg, repo);
  const found = extractCandidateEndpoints(md);
  const ts = nowIso();
  let added = 0;
  for (const c of found) {
    const exists = db
      .prepare(
        'SELECT id FROM discovery_candidates WHERE source_repo = ? AND endpoint = ?'
      )
      .get(repo, c.endpoint);
    if (exists) continue;
    db.prepare(
      `INSERT INTO discovery_candidates(provider_name, endpoint, source_repo, source_path, source_section, discovered_at, status, notes)
       VALUES (?,?,?,?,?,?,'NEEDS_REVIEW',?)`
    ).run(
      c.endpoint.replace(/^https?:\/\//, ''),
      c.endpoint,
      repo,
      'README.md',
      c.section,
      ts,
      'extracted from repository README — requires eligibility review + live probe before routing'
    );
    added += 1;
  }
  return { added, candidates: found };
}
