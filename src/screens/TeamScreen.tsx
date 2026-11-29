import { AgentCard } from '@/components/AgentCard';
import { PixelButton } from '@/components/PixelButton';
import { useStore } from '@/store/store';
import { en } from '@/i18n/strings';

/** TEAM — the roster: every agent as a card, hire button on top. */
export function TeamScreen({
  onOpenAgent,
  onHire
}: {
  onOpenAgent: (id: string) => void;
  onHire: () => void;
}) {
  const agents = useStore((s) => s.agents);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);

  return (
    <div className="screen">
      <header className="screen-head">
        <h1 className="screen-title">{en.team.title}</h1>
        <PixelButton size="sm" onClick={onHire}>
          + {en.team.hire}
        </PixelButton>
      </header>

      {agents.length === 0 ? (
        <div className="empty-state">
          <p>{en.team.empty}</p>
          <PixelButton onClick={onHire}>{en.team.hire}</PixelButton>
        </div>
      ) : (
        <div className="card-list">
          {agents.map((a) => (
            <AgentCard
              key={a.id}
              agent={a}
              selected={a.id === selectedId}
              onClick={() => {
                select(a.id);
                onOpenAgent(a.id);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
