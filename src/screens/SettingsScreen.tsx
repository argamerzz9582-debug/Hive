import { PixelButton } from '@/components/PixelButton';
import { useStore, ENGINES } from '@/store/store';
import { en } from '@/i18n/strings';

/** SETTINGS — appearance, engines, keys, about. Same sections as desktop,
 *  stacked for a phone. */
export function SettingsScreen({ onCredits }: { onCredits: () => void }) {
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const agents = useStore((s) => s.agents);

  return (
    <div className="screen">
      <header className="screen-head">
        <h1 className="screen-title">{en.settings.title}</h1>
      </header>

      <section className="settings-group">
        <h2 className="settings-head">{en.settings.appearance}</h2>
        <div className="settings-row">
          <span>{en.settings.theme}</span>
          <div className="seg">
            <button
              type="button"
              className={`seg-btn${settings.theme === 'light' ? ' on' : ''}`}
              onClick={() => setSettings({ theme: 'light' })}
            >
              {en.settings.light}
            </button>
            <button
              type="button"
              className={`seg-btn${settings.theme === 'dark' ? ' on' : ''}`}
              onClick={() => setSettings({ theme: 'dark' })}
            >
              {en.settings.dark}
            </button>
          </div>
        </div>
        <div className="settings-row">
          <span>{en.settings.season}</span>
          <div className="seg">
            <button
              type="button"
              className={`seg-btn${settings.season === 'none' ? ' on' : ''}`}
              onClick={() => setSettings({ season: 'none' })}
            >
              {en.settings.seasonNone}
            </button>
            <button
              type="button"
              className={`seg-btn${settings.season === 'halloween' ? ' on' : ''}`}
              onClick={() => setSettings({ season: 'halloween' })}
            >
              {en.settings.seasonHalloween}
            </button>
          </div>
        </div>
        <div className="settings-row">
          <span>{en.settings.hive}</span>
          <input
            className="text-input settings-input"
            value={settings.hiveName}
            onChange={(e) => setSettings({ hiveName: e.target.value })}
            maxLength={32}
          />
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-head">{en.settings.engines}</h2>
        <p className="settings-sub">{en.settings.enginesSub}</p>
        <div className="engine-list">
          {ENGINES.map((e) => (
            <div key={e.id} className="engine-row">
              <div>
                <div className="engine-label">{e.label}</div>
                <div className="engine-models">{e.models.slice(0, 2).join(' · ')}</div>
              </div>
              <span className={`engine-state ${e.ready ? 'ready' : 'missing'}`}>
                {e.ready ? en.settings.ready : en.settings.missing}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-head">{en.settings.keys}</h2>
        <p className="settings-sub">{en.settings.keysSub}</p>
        <div className="settings-row">
          <span>ANTHROPIC_API_KEY</span>
          <input className="text-input settings-input" type="password" placeholder="sk-••••••••" />
        </div>
        <div className="settings-row">
          <span>OPENAI_API_KEY</span>
          <input className="text-input settings-input" type="password" placeholder="sk-••••••••" />
        </div>
        <div className="settings-row">
          <span>GEMINI_API_KEY</span>
          <input className="text-input settings-input" type="password" placeholder="AIza••••••••" />
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-head">{en.settings.about}</h2>
        <div className="about-row">
          <span>{en.settings.version}</span>
          <b>0.1.0 · Android</b>
        </div>
        <div className="about-row">
          <span>{en.settings.language}</span>
          <b>{en.settings.english}</b>
        </div>
        <div className="about-row">
          <span>team</span>
          <b>{agents.length} agents</b>
        </div>
        <p className="about-note">{en.settings.offline}</p>
        <div className="about-actions">
          <PixelButton variant="secondary" size="md" onClick={onCredits}>
            {en.settings.credits}
          </PixelButton>
        </div>
      </section>
    </div>
  );
}
