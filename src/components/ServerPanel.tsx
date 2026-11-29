import { useState } from 'react';
import { useStore } from '@/store/store';
import { connectServer, disconnectServer } from '@/api/sync';

/**
 * SERVER section: hybrid mode switch between the offline office simulation
 * and a self-hosted HIVE execution server (HTTPS API + WebSocket).
 */
export function ServerPanel() {
  const settings = useStore((s) => s.settings);
  const connStatus = useStore((s) => s.connStatus);
  const connError = useStore((s) => s.connError);
  const toast = useStore((s) => s.toast);
  const conn = settings.connection;
  const [url, setUrl] = useState(conn.url);
  const [token, setToken] = useState(conn.token);
  const [busy, setBusy] = useState(false);

  const online = connStatus === 'online';

  const connect = async () => {
    setBusy(true);
    try {
      await connectServer(url.trim(), token.trim());
    } catch (err) {
      toast((err as Error).message.replace('server: ', ''), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-group">
      <h2 className="settings-head">SERVER</h2>
      <p className="settings-sub">
        Offline = on-device simulation. Connected = the self-hosted HIVE
        server owns agents, tasks, files and the strict Tier-A router.
      </p>

      <div className="settings-row">
        <span>Status</span>
        <span
          className={`engine-state ${online ? 'ready' : connStatus === 'connecting' ? 'missing' : 'missing'}`}
        >
          {online ? 'ONLINE' : connStatus === 'connecting' ? 'CONNECTING…' : 'OFFLINE'}
        </span>
      </div>

      <div className="form-field">
        <label className="form-label" htmlFor="srv-url">
          Server URL
        </label>
        <input
          id="srv-url"
          className="text-input"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="http://192.168.1.10:8787"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy || online}
        />
      </div>

      <div className="form-field">
        <label className="form-label" htmlFor="srv-token">
          HIVE token
        </label>
        <input
          id="srv-token"
          className="text-input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="printed by the server on first run"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy || online}
        />
      </div>

      <div className="settings-actions">
        {online ? (
          <button type="button" className="btn danger" onClick={() => disconnectServer()}>
            DISCONNECT
          </button>
        ) : (
          <button
            type="button"
            className="btn primary"
            onClick={() => void connect()}
            disabled={busy || !url.trim() || !token.trim()}
          >
            {busy ? 'CONNECTING…' : 'CONNECT'}
          </button>
        )}
      </div>

      {connError && <p className="free-hint">⚠ {connError}</p>}

      <p className="about-note">
        Run the server on your own machine:{' '}
        <code>npm run server</code> — it prints the URL and a{' '}
        <code>HIVE_TOKEN</code>. Keep them on your LAN/VPN; the app talks to it
        over HTTP(S) + WebSocket.
      </p>
    </section>
  );
}
