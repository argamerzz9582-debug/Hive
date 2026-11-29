import { useEffect, useRef } from 'react';
import type { TermLine } from '@/store/store';

/** The agent's terminal stream — JetBrains Mono, cream paper, newest at the
 *  bottom, auto-scrolled unless the user scrolled up. */
export function TerminalView({ lines, dense = false }: { lines: TermLine[]; dense?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div
      ref={ref}
      className={`terminal${dense ? ' terminal-dense' : ''}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {lines.length === 0 && <div className="terminal-line sys">— quiet —</div>}
      {lines.map((l) => (
        <div key={l.id} className={`terminal-line ${l.kind}`}>
          {l.text}
        </div>
      ))}
    </div>
  );
}
