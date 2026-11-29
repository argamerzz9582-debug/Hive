import { useState } from 'react';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PixelBadge } from '@/components/PixelBadge';
import { PixelButton } from '@/components/PixelButton';
import { TerminalView } from '@/components/TerminalView';
import { useStore, type Agent } from '@/store/store';
import { en } from '@/i18n/strings';

type DetailTab = 'terminal' | 'activity';

/** One agent up close: identity, terminal stream, and the command composer. */
export function AgentDetailScreen({
  agent,
  onBack
}: {
  agent: Agent;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>('terminal');
  const [draft, setDraft] = useState('');
  const pushLine = useStore((s) => s.pushLine);
  const patchAgent = useStore((s) => s.patchAgent);
  const fire = useStore((s) => s.fire);
  const activity = useStore((s) => s.activity);
  const toast = useStore((s) => s.toast);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    pushLine(agent.id, { text: `› ${text}`, kind: 'cmd' });
    setDraft('');
    patchAgent(agent.id, { status: 'thinking', action: 'reading your message', station: 'board' });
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
        <span><b>{en.team.engine}</b> {agent.engine}</span>
        <span><b>{en.team.model}</b> {agent.model}</span>
        <span><b>tokens</b> {agent.tokens.toLocaleString('en-US')}</span>
        <span><b>doing</b> {agent.action}</span>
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
              placeholder={en.agent.send}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') send();
              }}
              enterKeyHint="send"
            />
            <PixelButton size="md" onClick={send} disabled={!draft.trim()}>
              SEND
            </PixelButton>
          </div>
          <div className="detail-actions">
            <PixelButton
              variant="secondary"
              size="sm"
              onClick={() => {
                patchAgent(agent.id, { status: 'idle', action: 'restarted', station: 'desk' });
                pushLine(agent.id, { text: '$ restart', kind: 'cmd' });
                toast(`${agent.name} restarted`, 'info');
              }}
            >
              {en.agent.restart}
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
    </div>
  );
}
