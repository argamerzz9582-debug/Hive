import { useMemo, useState } from 'react';
import { useStore } from '@/store/store';
import { en } from '@/i18n/strings';

/** SHARED MEMORY — everything the hive has remembered, searchable. */
export function MemoryScreen() {
  const memory = useStore((s) => s.memory);
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return memory;
    return memory.filter(
      (m) =>
        m.title.toLowerCase().includes(needle) ||
        m.body.toLowerCase().includes(needle) ||
        m.tags.some((t) => t.includes(needle)) ||
        m.agent.toLowerCase().includes(needle)
    );
  }, [memory, q]);

  return (
    <div className="screen">
      <header className="screen-head">
        <h1 className="screen-title">{en.memory.title}</h1>
        <span className="screen-sub">{memory.length} {en.memory.entries}</span>
      </header>

      <div className="search-row">
        <input
          className="text-input search-input"
          value={q}
          placeholder={en.memory.search}
          onChange={(e) => setQ(e.target.value)}
          enterKeyHint="search"
          type="search"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">{en.memory.empty}</div>
      ) : (
        <div className="memory-list">
          {filtered.map((m) => (
            <article key={m.id} className="memory-card">
              <h2 className="memory-title">{m.title}</h2>
              <p className="memory-body">{m.body}</p>
              <footer className="memory-foot">
                <span className="memory-by">
                  {en.memory.by} {m.agent}
                </span>
                <span className="memory-tags">
                  {m.tags.map((t) => (
                    <span key={t} className="chip">
                      {t}
                    </span>
                  ))}
                </span>
                <span className="memory-time">
                  {new Date(m.updatedAt).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric'
                  })}
                </span>
              </footer>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
