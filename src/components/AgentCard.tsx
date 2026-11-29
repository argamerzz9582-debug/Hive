import { SpritePortrait } from './SpritePortrait';
import { PixelBadge } from './PixelBadge';
import type { Agent } from '@/store/store';
import { STATUS_COLORS } from '@/floor/engine';

/** One agent as a tappable card — used on the Team list and the floor strip. */
export function AgentCard({
  agent,
  selected,
  compact = false,
  onClick
}: {
  agent: Agent;
  selected?: boolean;
  compact?: boolean;
  onClick?: () => void;
}) {
  const tokens = agent.tokens.toLocaleString('en-US');
  return (
    <button
      type="button"
      className={`agent-card${selected ? ' on' : ''}${compact ? ' compact' : ''}`}
      onClick={onClick}
      style={selected ? ({ ['--card-accent' as string]: STATUS_COLORS[agent.status] }) : undefined}
    >
      <span className="agent-card-face">
        <SpritePortrait character={agent.character} size={compact ? 34 : 44} background="var(--cth-cream-200)" />
        <span className="agent-card-dot" style={{ background: STATUS_COLORS[agent.status] }} />
      </span>
      <span className="agent-card-main">
        <span className="agent-card-name">{agent.name}</span>
        <span className="agent-card-role">{agent.role}</span>
        {!compact && (
          <span className="agent-card-meta">
            {agent.action} · {tokens} tokens
          </span>
        )}
      </span>
      {!compact && <PixelBadge status={agent.status} />}
    </button>
  );
}
