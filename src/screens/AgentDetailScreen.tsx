import { useEffect, useState } from 'react';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PixelBadge } from '@/components/PixelBadge';
import { PixelButton } from '@/components/PixelButton';
import { Sheet } from '@/components/Sheet';
import { TerminalView } from '@/components/TerminalView';
import { useStore, ENGINES, type Agent } from '@/store/store';
import { isFreeAgent, modelLabel, routeIntoTerminal, buildMessages } from '@/ai/freeAgent';
import { getClient } from '@/api/sync';
import { en } from '@/i18n/strings';

type DetailTab = 'terminal' | 'activity';

/** One agent up close: identity, terminal stream, command composer, and the
 *  model switcher — every agent owns its model. */
export function AgentDetailScreen({
  agent,
  onBack
}: {
  agent: Agent;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>('terminal');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const pushLine = useStore((s) => s.pushLine);
  const patchAgent = useStore((s) => s.patchAgent);
  const fire = useStore((s) => s.fire);
  const activity = useStore((s) => s.activity);
  const toast = useStore((s) => s.toast);
  const autoShift = useStore((s) => s.settings.autoShift);
  const connStatus = useStore((s) => s.connStatus);
  const [verifiedModels, setVerifiedModels] = useState<string[] | null>(null);

  const free = isFreeAgent(agent);
  const engine = ENGINES.find((e) => e.id === agent.engine);
  const online = connStatus === 'online' && getClient() !== null;

  // Verified model options come from the server (never a static list).
  useEffect(() => {
    if (!modelOpen || !online || verifiedModels !== null) return;
    const c = getClient();
    if (!c) return;
    c.providers()
      .then((r) => {
        const ids = r.providers.filter((p) => p.routable).map((p) => p.id);
        setVerifiedModels(['auto', ...ids]);
      })
      .catch(() => setVerifiedModels(['auto']));
  }, [modelOpen, online, verifiedModels]);

  const send = () => {
    const text = draft.trim();
    if (!text || busy) return;
    pushLine(agent.id, { text: `› ${text}`, kind: 'cmd' });
    setDraft('');
    patchAgent(agent.id, { status: 'thinking', action: 'reading your message', station: 'board' });

    // Connected mode: the server runs the real bounded agent turn; WS steps
    // stream into this terminal while the request is in flight.
    if (online) {
      const client = getClient()!;
      setBusy(true);
      pushLine(agent.id, { text: '→ routed via HIVE server…', kind: 'sys' });
      void (async () => {
        try {
          const { outcome } = await client.runAgent(agent.id, { message: text });
          const routeNote = outcome.route
            ? ` · ${outcome.route.providerId}/${outcome.route.model} (${outcome.route.latencyMs}ms)`
            : '';
          if (outcome.status === 'completed') {
            pushLine(agent.id, { text: `✓ ${outcome.reason}${routeNote}`, kind: 'sys' });
          } else if (outcome.status === 'no_task') {
            pushLine(agent.id, { text: `· ${outcome.reason}`, kind: 'sys' });
          } else if (outcome.status === 'cancelled') {
            pushLine(agent.id, { text: `■ ${outcome.reason}`, kind: 'sys' });
          } else {
            pushLine(agent.id, { text: `! ${outcome.reason}`, kind: 'err' });
          }
        } catch (err) {
          pushLine(agent.id, { text: `! server: ${(err as Error).message}`, kind: 'err' });
        }
        patchAgent(agent.id, { status: 'idle', action: 'at desk', station: 'desk' });
        setBusy(false);
      })();
      return;
    }

    if (free) {
      setBusy(true);
      void (async () => {
        const out = await routeIntoTerminal(
          agent,
          buildMessages(agent, text),
          (line) => pushLine(agent.id, line),
          autoShift
        );
        if (out.ok) {
          pushLine(agent.id, { text: out.result.text, kind: 'out' });
          const cur = useStore.getState().agents.find((a) => a.id === agent.id);
          patchAgent(agent.id, { tokens: (cur?.tokens ?? 0) + Math.ceil(out.result.text.length / 4) });
        } else {
          pushLine(agent.id, { text: `! free route unavailable — ${out.error}`, kind: 'err' });
          pushLine(agent.id, {
            text: '● Got it — I will pick this up as soon as a route recovers.',
            kind: 'thought'
          });
        }
        patchAgent(agent.id, { status: 'idle', action: 'at desk', station: 'desk' });
        setBusy(false);
      })();
      return;
    }

    setTimeout(() => {
      pushLine(agent.id, {
        text: '● On it — folding this into the current work.',
        kind: 'thought'
      });
      patchAgent(agent.id, { status: 'working', action: 'working on your ask', station: 'terminal' });
    }, 900);
    setTimeout(() => {
      pushLine(agent.id, { text: '✓ done — replied above.', kind: 'out' });
      patchAgent(agent.id, { status: 'idle', action: 'at desk', station: 'desk' });
    }, 3200);
  };

  const pickModel = (m: string) => {
    patchAgent(agent.id, { model: m });
    setModelOpen(false);
    pushLine(agent.id, { text: `⚙ model → ${modelLabel(m)}`, kind: 'sys' });
    toast(`${agent.name} → ${modelLabel(m)}`, 'info');
  };

  return (
    <div className="screen screen-detail">
      <header className="detail-head">
        <button type="button" className="back-btn" onClick={onBack} aria-label="Back">
          ‹ {en.nav.team}
        </button>
        <div className="detail-id">
          <SpritePortrait character={agent.character} size={40} background="var(--cth-cream-200)" />
          <div>
            <div className="detail-name">{agent.name}</div>
            <div className="detail-role">{agent.role}</div>
          </div>
          <PixelBadge status={agent.status} />
        </div>
      </header>

      <div className="detail-stats">
        <span>
          <b>{en.team.engine}</b> {engine?.label ?? agent.engine}
        </span>
        <button type="button" className="stat-chip" onClick={() => setModelOpen(true)}>
          <b>{en.team.model}</b> {modelLabel(agent.model)} <i className="stat-edit">change</i>
        </button>
        <span>
          <b>tokens</b> {agent.tokens.toLocaleString('en-US')}
        </span>
        <span>
          <b>doing</b> {agent.action}
        </span>
        {free && (
          <span className="stat-wide route-note">
            <b>route</b> anon · keyless
            <i>{autoShift ? 'auto-shift ON' : 'auto-shift OFF'}</i>
          </span>
        )}
      </div>

      <div className="tab-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'terminal'}
          className={`tab${tab === 'terminal' ? ' on' : ''}`}
          onClick={() => setTab('terminal')}
        >
          {en.agent.terminal}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'activity'}
          className={`tab${tab === 'activity' ? ' on' : ''}`}
          onClick={() => setTab('activity')}
        >
          {en.agent.activity}
        </button>
      </div>

      {tab === 'terminal' ? (
        <>
          <TerminalView lines={agent.terminal} />
          <div className="composer">
            <input
              className="composer-input"
              value={draft}
              placeholder={free ? `Ask ${agent.name} (free route)…` : en.agent.send}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') send();
              }}
              enterKeyHint="send"
              disabled={busy}
            />
            <PixelButton size="md" onClick={send} disabled={!draft.trim() || busy}>
              {busy ? '…' : 'SEND'}
            </PixelButton>
          </div>
          <div className="detail-actions">
            <PixelButton
              variant="secondary"
              size="sm"
              onClick={() => {
                if (online) {
                  // Stop cancels the server-side turn at the next step boundary.
                  void getClient()!
                    .stopAgent(agent.id)
                    .then(() => {
                      pushLine(agent.id, { text: '$ stop (server)', kind: 'cmd' });
                      toast(`${agent.name} stopped`, 'info');
                      patchAgent(agent.id, { status: 'idle', action: 'clocked out', station: 'desk' });
                    })
                    .catch((err) => toast((err as Error).message, 'warn'));
                  return;
                }
                patchAgent(agent.id, { status: 'idle', action: 'restarted', station: 'desk' });
                pushLine(agent.id, { text: '$ restart', kind: 'cmd' });
                toast(`${agent.name} restarted`, 'info');
              }}
            >
              {online ? 'STOP' : en.agent.restart}
            </PixelButton>
            <PixelButton
              variant="destructive"
              size="sm"
              onClick={() => {
                fire(agent.id);
                onBack();
              }}
            >
              {en.agent.fire}
            </PixelButton>
          </div>
        </>
      ) : (
        <div className="activity-list">
          {activity.length === 0 && <div className="empty-inline">Nothing yet.</div>}
          {activity.map((a) => (
            <div key={a.id} className={`activity-row kind-${a.kind}`}>
              <span className="activity-time">
                {new Date(a.ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span>{a.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Own-model switcher: every hired agent owns its model. */}
      <Sheet open={modelOpen} title={`${agent.name.toUpperCase()} · MODEL`} onClose={() => setModelOpen(false)}>
        <div className="form-field">
          <label className="form-label">ENGINE</label>
          <div className="chip-grid">
            {(engine ? [engine] : []).map((e) => (
              <span key={e.id} className="chip-btn on">
                {e.label}
              </span>
            ))}
          </div>
        </div>
        <div className="form-field">
          <label className="form-label">MODEL</label>
          <div className="chip-grid">
            {(online
              ? (verifiedModels ?? ['auto'])
              : engine?.models ?? [agent.model]
            ).map((m) => (
              <button
                key={m}
                type="button"
                className={`chip-btn${agent.model === m ? ' on' : ''}`}
                onClick={() => pickModel(m)}
              >
                {online ? (m === 'auto' ? 'auto · best verified' : `${m} (verified)`) : modelLabel(m)}
              </button>
            ))}
          </div>
          {online && verifiedModels === null && (
            <p className="free-hint">loading verified models…</p>
          )}
          {online && verifiedModels !== null && (
            <p className="free-hint">
              Server rejects any model outside the VERIFIED_TIER_A pool.
            </p>
          )}
        </div>
        {free && (
          <p className="settings-sub" style={{ margin: 0 }}>
            {autoShift
              ? 'Rate-limited? The router shifts to the next free model automatically.'
              : 'Auto-shift is off — this model is tried alone.'}
          </p>
        )}
      </Sheet>
    </div>
  );
}
