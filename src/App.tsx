import { useEffect, useState } from 'react';
import { useStore } from '@/store/store';
import { startSimulation, stopSimulation } from '@/store/simulation';
import { autoConnect } from '@/api/sync';
import { setSeason } from '@/design/season';
import { BottomNav, type TabKey } from '@/components/BottomNav';
import { ToastHost } from '@/components/ToastHost';
import { FloorScreen } from '@/screens/FloorScreen';
import { TeamScreen } from '@/screens/TeamScreen';
import { AgentDetailScreen } from '@/screens/AgentDetailScreen';
import { BoardScreen } from '@/screens/BoardScreen';
import { MemoryScreen } from '@/screens/MemoryScreen';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { AddAgentSheet } from '@/screens/AddAgentSheet';
import { Onboarding } from '@/screens/Onboarding';
import { CreditsSheet } from '@/screens/CreditsSheet';
import { en } from '@/i18n/strings';

export function App() {
  const hydrate = useStore((s) => s.hydrate);
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const agents = useStore((s) => s.agents);
  const asks = useStore((s) => s.asks);
  const selectedId = useStore((s) => s.selectedId);
  const connStatus = useStore((s) => s.connStatus);

  const [tab, setTab] = useState<TabKey>('floor');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [hireOpen, setHireOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  // Reconnect to the self-hosted server if the user left it enabled.
  useEffect(() => {
    autoConnect();
  }, []);

  // Theme (light/dark) rides on <html> exactly like the desktop app.
  useEffect(() => {
    document.documentElement.dataset.cthTheme = settings.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', settings.theme === 'dark' ? '#17171B' : '#FFF8E7');
  }, [settings.theme]);

  // Season rides alongside (costumes on the cast) via the ported season module,
  // which also stamps data-cth-season on <html> and boot-caches to localStorage.
  useEffect(() => {
    setSeason(settings.season);
  }, [settings.season]);

  // The office runs once the person has clocked in.
  useEffect(() => {
    if (!settings.onboarded) return;
    startSimulation();
    return () => stopSimulation();
  }, [settings.onboarded]);

  if (!settings.onboarded) {
    return <Onboarding onDone={() => setSettings({ onboarded: true })} />;
  }

  const detailAgent = detailId ? agents.find((a) => a.id === detailId) : null;

  const openAgent = (id: string) => setDetailId(id);

  return (
    <div className="app">
      <header className="app-bar">
        <div className="app-bar-brand">
          <span className="app-logo" aria-hidden>
            MD
          </span>
          <div className="app-bar-text">
            <strong>{en.app.title}</strong>
            <span>{settings.hiveName}</span>
          </div>
        </div>
        <div className="app-bar-status">
          {settings.connection?.mode === 'connected' && (
            <span
              className={`srv-chip ${connStatus}`}
              title={`server ${connStatus}`}
              aria-label={`server ${connStatus}`}
            >
              {connStatus === 'online' ? 'SRV' : connStatus === 'connecting' ? '…' : 'OFF'}
            </span>
          )}
          <span className="pulse-dot" aria-hidden />
          {agents.filter((a) => a.status === 'working').length} working
        </div>
      </header>

      <main className="app-main">
        {detailAgent ? (
          <AgentDetailScreen agent={detailAgent} onBack={() => setDetailId(null)} />
        ) : tab === 'floor' ? (
          <FloorScreen onOpenAgent={openAgent} />
        ) : tab === 'team' ? (
          <TeamScreen onOpenAgent={openAgent} onHire={() => setHireOpen(true)} />
        ) : tab === 'board' ? (
          <BoardScreen />
        ) : tab === 'memory' ? (
          <MemoryScreen />
        ) : (
          <SettingsScreen onCredits={() => setCreditsOpen(true)} />
        )}
      </main>

      {!detailAgent && (tab === 'floor' || tab === 'team' || tab === 'board') && (
        <button
          type="button"
          className="fab"
          aria-label={en.team.hire}
          onClick={() => setHireOpen(true)}
        >
          +
        </button>
      )}

      <BottomNav
        active={tab}
        onChange={(t) => {
          setDetailId(null);
          setTab(t);
        }}
        badge={{ board: asks.length || undefined }}
      />

      <AddAgentSheet open={hireOpen} onClose={() => setHireOpen(false)} />
      <CreditsSheet open={creditsOpen} onClose={() => setCreditsOpen(false)} />
      <ToastHost />
    </div>
  );
}
