import { CSSProperties } from 'react';

export type BadgeStatus =
  | 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'success';

const colorByStatus: Record<BadgeStatus, string> = {
  idle: 'var(--cth-status-idle)',
  thinking: 'var(--cth-status-thinking)',
  working: 'var(--cth-status-working)',
  waiting: 'var(--cth-status-waiting)',
  blocked: 'var(--cth-status-blocked)',
  success: 'var(--cth-status-success)'
};

const labelByStatus: Record<BadgeStatus, string> = {
  idle: 'idle',
  thinking: 'thinking',
  working: 'working',
  waiting: 'waiting',
  blocked: 'needs you',
  success: 'done'
};

export function PixelBadge({
  status,
  label,
  style
}: {
  status: BadgeStatus;
  label?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        flexShrink: 0,
        gap: 6,
        padding: '2px 8px 0',
        background: 'var(--cth-cream-100)',
        boxShadow: `inset 0 0 0 1px ${colorByStatus[status]}`,
        fontFamily: 'var(--cth-font-ui)',
        fontSize: 'var(--cth-text-body-sm)',
        lineHeight: '18px',
        color: 'var(--cth-ink-900)',
        userSelect: 'none',
        ...style
      }}
    >
      <span
        style={{
          width: 8,
          height: 8,
          background: colorByStatus[status],
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
        }}
      />
      {label ?? labelByStatus[status]}
    </span>
  );
}
