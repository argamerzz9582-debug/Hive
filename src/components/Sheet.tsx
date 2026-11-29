import { ReactNode, useEffect } from 'react';

/** Bottom sheet — the Android-native modal shape: slides up from the edge,
 *  scrim tap or ESC to dismiss, content scrolls inside. */
export function Sheet({
  open,
  title,
  onClose,
  children,
  footer
}: {
  open: boolean;
  title?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="sheet-root" role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-scrim" onClick={onClose} />
      <div className="sheet-panel">
        <div className="sheet-grab" aria-hidden />
        {title && (
          <header className="sheet-title">
            <span>{title}</span>
            <button type="button" className="sheet-x" aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </header>
        )}
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
      </div>
    </div>
  );
}
