import { en } from '@/i18n/strings';

export type TabKey = 'floor' | 'team' | 'board' | 'memory' | 'settings';

const TABS: Array<{ key: TabKey; label: string; glyph: string }> = [
  { key: 'floor', label: en.nav.floor, glyph: '▦' },
  { key: 'team', label: en.nav.team, glyph: '☺' },
  { key: 'board', label: en.nav.board, glyph: '✓' },
  { key: 'memory', label: en.nav.memory, glyph: '✦' },
  { key: 'settings', label: en.nav.settings, glyph: '⚙' }
];

export function BottomNav({
  active,
  onChange,
  badge
}: {
  active: TabKey;
  onChange: (t: TabKey) => void;
  badge?: Partial<Record<TabKey, number>>;
}) {
  return (
    <nav className="bottom-nav" aria-label="Main">
      {TABS.map((tab) => {
        const on = active === tab.key;
        const n = badge?.[tab.key];
        return (
          <button
            key={tab.key}
            type="button"
            className={`nav-item${on ? ' on' : ''}`}
            aria-current={on ? 'page' : undefined}
            onClick={() => onChange(tab.key)}
          >
            <span className="nav-glyph" aria-hidden>
              {tab.glyph}
              {n ? <span className="nav-badge">{n > 9 ? '9+' : n}</span> : null}
            </span>
            <span className="nav-label">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
