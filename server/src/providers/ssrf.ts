import dns from 'node:dns/promises';
import net from 'node:net';
import type { ServerConfig } from '../config.js';

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

const dnsCache = new Map<string, { addrs: string[]; at: number }>();
const DNS_TTL_MS = 60_000;

function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd')) return true; // fc00::/7
    if (v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')) return true;
    if (v.startsWith('::ffff:')) {
      const v4 = v.slice(7);
      if (net.isIPv4(v4)) return isPrivateAddress(v4);
      return false;
    }
    return false;
  }
  return true;
}

/**
 * Approved-host + private-IP guard for every upstream request.
 * Only hosts from the operator-approved allowlist may be called; private,
 * loopback, link-local and metadata addresses are rejected unless the
 * test-only allowLocalUpstream flag is set. Redirects must be re-checked.
 */
export async function assertApprovedUpstream(
  raw: string,
  cfg: ServerConfig
): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsrfError(`invalid URL: ${raw}`);
  }
  const httpsOk = u.protocol === 'https:';
  const httpOk = cfg.allowLocalUpstream && u.protocol === 'http:';
  if (!httpsOk && !httpOk) {
    throw new SsrfError(`scheme not allowed: ${u.protocol}`);
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!cfg.approvedHosts.has(host)) {
    throw new SsrfError(`host not in approved upstream allowlist: ${host}`);
  }
  if (net.isIP(host)) {
    if (!cfg.allowLocalUpstream && isPrivateAddress(host)) {
      throw new SsrfError(`private address not allowed: ${host}`);
    }
    return u;
  }
  let addrs: string[];
  const cached = dnsCache.get(host);
  if (cached && Date.now() - cached.at < DNS_TTL_MS) {
    addrs = cached.addrs;
  } else {
    try {
      const res = await dns.lookup(host, { all: true });
      addrs = res.map((r) => r.address);
      dnsCache.set(host, { addrs, at: Date.now() });
    } catch (err) {
      throw new SsrfError(`dns lookup failed for ${host}: ${String(err)}`);
    }
  }
  if (!cfg.allowLocalUpstream && addrs.some(isPrivateAddress)) {
    throw new SsrfError(`resolved private address for ${host}`);
  }
  return u;
}

/** fetch() that enforces the guard on the initial URL and every redirect. */
export async function guardedFetch(
  raw: string,
  init: RequestInit,
  cfg: ServerConfig,
  maxRedirects = 3
): Promise<Response> {
  let current = raw;
  for (let i = 0; i <= maxRedirects; i++) {
    await assertApprovedUpstream(current, cfg);
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      const next = new URL(res.headers.get('location')!, current).toString();
      current = next;
      continue;
    }
    return res;
  }
  throw new SsrfError('too many redirects');
}
