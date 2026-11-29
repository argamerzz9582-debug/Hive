import { useMemo, useState } from 'react';
import { Sheet } from '@/components/Sheet';
import { PixelButton } from '@/components/PixelButton';
import { SpritePortrait } from '@/components/SpritePortrait';
import { useStore, ENGINES } from '@/store/store';
import { OFFICE_CAST } from '@/scene/office/castRoster';
import { modelLabel, FREE_ENGINE } from '@/ai/freeAgent';
import { en } from '@/i18n/strings';
import type { OfficeCharacterName } from '@/scene/office/castRoster';

/** HIRE — name, role, engine, model, face. A bottom sheet, not a dialog. */
export function AddAgentSheet({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const hire = useStore((s) => s.hire);
  const agents = useStore((s) => s.agents);

  const [name, setName] = useState('');
  const [role, setRole] = useState<string>(en.addAgent.roles[0]);
  const [engineId, setEngineId] = useState('claude-code');
  const [model, setModel] = useState(ENGINES[0].models[0]);
  const [character, setCharacter] = useState<OfficeCharacterName | null>(null);

  const engine = ENGINES.find((e) => e.id === engineId) ?? ENGINES[0];

  const usedCharacters = useMemo(
    () => new Set(agents.map((a) => a.character)),
    [agents]
  );
  const freeCast = OFFICE_CAST.filter((c) => !usedCharacters.has(c.name));
  const face = character ?? freeCast[0]?.name ?? OFFICE_CAST[0].name;

  const submit = () => {
    const finalName = name.trim() || (freeCast[0]?.displayName ?? 'Agent');
    const seat = agents.length;
    hire({
      name: finalName,
      role,
      engine: engine.id,
      model,
      character: face,
      seat
    });
    setName('');
    setCharacter(null);
    onClose();
  };

  return (
    <Sheet open={open} title={en.addAgent.title} onClose={onClose}>
      <div className="form-field">
        <label className="form-label" htmlFor="hire-name">
          {en.addAgent.name}
        </label>
        <input
          id="hire-name"
          className="text-input"
          value={name}
          placeholder={en.addAgent.namePh}
          onChange={(e) => setName(e.target.value)}
          maxLength={24}
        />
      </div>

      <div className="form-field">
        <label className="form-label">{en.addAgent.role}</label>
        <div className="chip-grid">
          {en.addAgent.roles.map((r) => (
            <button
              key={r}
              type="button"
              className={`chip-btn${role === r ? ' on' : ''}`}
              onClick={() => setRole(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="form-field">
        <label className="form-label">{en.addAgent.engine}</label>
        <div className="chip-grid">
          {ENGINES.map((e) => (
            <button
              key={e.id}
              type="button"
              className={`chip-btn${engineId === e.id ? ' on' : ''}${e.ready ? '' : ' warn'}`}
              onClick={() => {
                setEngineId(e.id);
                setModel(e.models[0]);
              }}
            >
              {e.label}
              {!e.ready && ' ·'}
            </button>
          ))}
        </div>
        {engineId === FREE_ENGINE && (
          <p className="free-hint">keyless · anonymous · rate limit par auto-shift</p>
        )}
      </div>

      <div className="form-field">
        <label className="form-label">{en.addAgent.model}</label>
        <div className="chip-grid">
          {engine.models.map((m) => (
            <button
              key={m}
              type="button"
              className={`chip-btn${model === m ? ' on' : ''}`}
              onClick={() => setModel(m)}
            >
              {modelLabel(m)}
            </button>
          ))}
        </div>
        {engineId === FREE_ENGINE && (
          <p className="free-hint">auto = best free route · pin = provider pehle, phir failover</p>
        )}
      </div>

      <div className="form-field">
        <label className="form-label">{en.addAgent.character}</label>
        <div className="face-grid">
          {(freeCast.length ? freeCast : OFFICE_CAST).slice(0, 12).map((c) => (
            <button
              key={c.name}
              type="button"
              className={`face-btn${face === c.name ? ' on' : ''}`}
              onClick={() => setCharacter(c.name)}
              title={`${c.displayName} — ${c.blurb}`}
            >
              <SpritePortrait
                character={c.name}
                size={40}
                background={face === c.name ? 'var(--cth-sky-light)' : 'var(--cth-cream-200)'}
              />
              <span>{c.displayName}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="sheet-actions">
        <PixelButton variant="secondary" size="lg" onClick={onClose}>
          {en.addAgent.cancel}
        </PixelButton>
        <PixelButton size="lg" onClick={submit} fullWidth>
          {en.addAgent.hire}
        </PixelButton>
      </div>
    </Sheet>
  );
}
