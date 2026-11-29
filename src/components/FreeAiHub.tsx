import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from '@/store/store';
import { getClient } from '@/api/sync';
import {
  subscribeRouteHealth,
  routeHealthSnapshot,
  type ProviderHealth,
} from '@/ai/router';
import type {
  DiscoveryCandidate,
  EligibilityEvidence,
  ProviderHealthRow,
  ServerProvider,
} from '@/api/types';

/**
 * FREE AI HUB — verified Tier-A providers, evidence, limits and exclusions.
 * Connected: server is the source of truth (evidence + live health).
 * Offline: the client-side router snapshot, clearly labelled as unverified.
 */
export function FreeAiHub() {
  const connStatus = useStore((s) => s.connStatus);
  const autoShift = useStore((s) => s.settings.autoShift);
  const setSettings = useStore((s) => s.setSettings);
  const toast = useStore((s) => s.toast);
  const online = connStatus === 'online';

  const [providers, setProviders] = useState<ServerProvider[]>([]);
  const [health, setHealth] = useState<ProviderHealthRow[]>([]);
  const [evidence, setEvidence] = useState<EligibilityEvidence[]>([]);
  const [candidates, setCandidates] = useState<DiscoveryCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  const refresh = useCallback(async () => {
    const c = getClient();
    if (!c) return;
    try {
      const [p, h, e] = await Promise.all([c.providers(), c.providerHealth(), c.providerEvidence()]);
      setProviders(p.providers);
      setHealth(h.providers);
      setEvidence(e.evidence);
      setCandidates(e.discoveryCandidates);
    } catch {
      /* status chip already shows connection trouble */
    }
  }, []);

  useEffect(() => {
    if (!online) return;
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener('hive:providers-changed', onChange);
    return () => window.removeEventListener('hive:providers-changed', onChange);
  }, [online, refresh]);

  const runVerify = async () => {
    setBusy(true);
    try {
      const c = getClient()!;
      const res = await c.verifyProviders();
      const okCount = res.results.filter((r) => r.state === 'VERIFIED_TIER_A').length;
      toast(`verification done · ${okCount} verified`, okCount > 0 ? 'success' : 'warn');
      await refresh();
    } catch (err) {
      toast((err as Error).message, 'warn');
    } finally {
      setBusy(false);
    }
  };

  const runRefresh = async () => {
    setBusy(true);
    try {
      await getClient()!.refreshProviders();
      toast('health refreshed', 'success');
      await refresh();
    } catch (err) {
      toast((err as Error).message, 'warn');
    } finally {
      setBusy(false);
    }
  };

  const runDiscover = async () => {
    setDiscovering(true);
    try {
      const c = getClient()!;
      let total = 0;
      for (const repo of [
        'itsPremkumar/omniroute-free-ai-providers',
        'mnfst/awesome-free-llm-apis',
      ]) {
        const r = await c.discover(repo);
        total += r.added;
      }
      toast(`discovered ${total} new candidate(s) — review required`, 'success');
      await refresh();
    } catch (err) {
      toast((err as Error).message, 'warn');
    } finally {
      setDiscovering(false);
    }
  };

  const verified = providers.filter((p) => p.eligibility === 'VERIFIED_TIER_A');
  const verifiedModels = verified.reduce((n, p) => n + p.modelCount, 0);
  const healthById = new Map(health.map((h) => [h.id, h]));
  const lastCheck = verified
    .map((p) => p.last_checked_at)
    .filter(Boolean)
    .sort()
    .pop();

  return (
    <section className="settings-group">
      <h2 className="settings-head">FREE AI HUB</h2>

      {online ? (
        <>
          <div className="settings-row">
            <span>Verified Tier-A</span>
            <strong>{verified.length} provider{verified.length === 1 ? '' : 's'}</strong>
          </div>
          <div className="settings-row">
            <span>Verified models</span>
            <strong>{verifiedModels}</strong>
          </div>
          <div className="settings-row">
            <span>Last verification</span>
            <span className="engine-models">{lastCheck ? new Date(lastCheck).toLocaleString() : 'never'}</span>
          </div>

          <div className="settings-actions">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void runVerify()}>
              {busy ? 'WORKING…' : 'RUN LIVE VERIFICATION'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runRefresh()}>
              REFRESH HEALTH
            </button>
            <button type="button" className="btn" disabled={discovering} onClick={() => void runDiscover()}>
              {discovering ? 'DISCOVERING…' : 'DISCOVER CANDIDATES'}
            </button>
          </div>
          <p className="free-hint">
            Verification sends one tiny anonymous request per provider — no keys,
            no signup. Discovery only adds NEEDS_REVIEW candidates; it never
            activates anything.
          </p>

          <div className="provider-list">
            {providers.map((p) => {
              const h = healthById.get(p.id);
              const state =
                p.eligibility === 'VERIFIED_TIER_A'
                  ? h && h.cooldownRemainingMs > 0
                    ? `COOL ${Math.ceil(h.cooldownRemainingMs / 1000)}s`
                    : 'OK'
                  : p.eligibility === 'DISQUALIFIED'
                    ? 'OUT'
                    : p.eligibility === 'POLICY_RESTRICTED'
                      ? 'POLICY'
                      : p.eligibility === 'TEMPORARILY_UNAVAILABLE'
                        ? 'DOWN'
                        : 'REVIEW';
              return (
                <div key={p.id} className="provider-row">
                  <div>
                    <div className="engine-label">
                      {p.name}{' '}
                      {p.docs_url && (
                        <a href={p.docs_url} target="_blank" rel="noreferrer" className="stat-edit">
                          docs
                        </a>
                      )}{' '}
                      {p.terms_url && (
                        <a href={p.terms_url} target="_blank" rel="noreferrer" className="stat-edit">
                          terms
                        </a>
                      )}
                    </div>
                    <div className="engine-models">
                      {p.eligibility_reason ?? p.notes ?? p.endpoint}
                      {h?.avgLatencyMs != null ? ` · ${Math.round(h.avgLatencyMs)}ms` : ''}
                      {p.modelCount ? ` · ${p.modelCount} models` : ''}
                    </div>
                  </div>
                  <span
                    className={`engine-state ${state === 'OK' ? 'ready' : 'missing'}`}
                  >
                    {state}
                  </span>
                </div>
              );
            })}
          </div>

          {candidates.length > 0 && (
            <>
              <h3 className="settings-head" style={{ marginTop: 14 }}>
                CANDIDATES (NEEDS REVIEW)
              </h3>
              <div className="provider-list">
                {candidates.slice(0, 8).map((c) => (
                  <div key={c.id} className="provider-row">
                    <div>
                      <div className="engine-label">{c.provider_name}</div>
                      <div className="engine-models">
                        {c.source_repo}
                        {c.source_section ? ` · ${c.source_section}` : ''}
                      </div>
                    </div>
                    <span className="engine-state missing">{c.status}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {evidence.length > 0 && (
            <p className="about-note">
              Evidence log: {evidence.length} record(s) — see{' '}
              <code>GET /api/providers/evidence</code> for the full table
              (method, URL, timestamps, failure reasons).
            </p>
          )}
        </>
      ) : (
        <OfflineHub />
      )}

      <div className="settings-row" style={{ marginTop: 8 }}>
        <span>Auto-shift on rate limit</span>
        <div className="seg">
          <button
            type="button"
            className={`seg-btn${autoShift ? ' on' : ''}`}
            onClick={() => setSettings({ autoShift: true })}
          >
            ON
          </button>
          <button
            type="button"
            className={`seg-btn${!autoShift ? ' on' : ''}`}
            onClick={() => setSettings({ autoShift: false })}
          >
            OFF
          </button>
        </div>
      </div>
    </section>
  );
}

/** Offline view: client router health (unverified until a server confirms). */
function OfflineHub() {
  const list = useSyncExternalStore(subscribeRouteHealth, routeHealthSnapshot);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  return (
    <>
      <p className="free-hint">
        Offline simulation — client router health below. Connect a server to
        run live Tier-A verification, evidence logs and the strict gate.
      </p>
      <div className="provider-list">
        {list.map((p: ProviderHealth) => {
          const cooling = p.cooldownUntil > Date.now();
          const left = cooling ? Math.ceil((p.cooldownUntil - Date.now()) / 1000) : 0;
          const state = cooling ? `cool ${left}s` : p.state === 'ok' ? 'ok' : p.state === 'error' ? 'off' : 'idle';
          return (
            <div key={p.provider} className="provider-row">
              <div>
                <div className="engine-label">{p.label}</div>
                <div className="engine-models">
                  {p.lastModel ?? '—'}
                  {p.lastMs ? ` · ${p.lastMs}ms` : ''}
                  {p.successes ? ` · ${p.successes}✓` : ''}
                </div>
              </div>
              <span className={`engine-state ${cooling ? 'missing' : p.state === 'ok' ? 'ready' : 'missing'}`}>
                {state.toUpperCase()}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
