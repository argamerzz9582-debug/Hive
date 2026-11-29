import { OfficeCanvas } from '@/floor/OfficeCanvas';
import { AgentCard } from '@/components/AgentCard';
import { useStore } from '@/store/store';
import { en } from '@/i18n/strings';

/** FLOOR — the office you can watch. Canvas on top, roster strip under it. */
export function FloorScreen({ onOpenAgent }: { onOpenAgent: (id: string) => void }) {
  const agents = useStore((s) => s.agents);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const hiveName = useStore((s) => s.settings.hiveName);

  return (
    <div className="screen screen-floor">
      <div className="floor-head">
        <div>
          <div className="floor-head-title">{en.floor.title}</div>
          <div className="floor-head-sub">{hiveName} · {agents.length} on the floor</div>
        </div>
        <div className="floor-head-hint">drag · pinch · tap</div>
      </div>

      <OfficeCanvas />

      <div className="floor-strip" role="list" aria-label="Agents on the floor">
        {agents.length === 0 && <div className="floor-empty">{en.floor.empty}</div>}
        {agents.map((a) => (
          <div role="listitem" key={a.id} className="floor-strip-item">
            <AgentCard
              agent={a}
              compact
              selected={a.id === selectedId}
              onClick={() => {
                select(a.id);
                onOpenAgent(a.id);
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
