import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ClientStatus } from '@shared/types';
import { initials, STATUS_LABEL } from '@/lib/format';

/** Tonalità fredda stabile per cliente (180–260): stesso nome, stesso colore ovunque. */
export function hueFor(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 180 + (h % 81);
}

export function Monogram({ name, size, all }: { name: string; size?: 'lg'; all?: boolean }) {
  return (
    <span
      className={`mono-tile${size ? ' mono-tile--lg' : ''}${all ? ' mono-tile--all' : ''}`}
      style={all ? undefined : ({ '--h': hueFor(name) } as React.CSSProperties)}
      aria-hidden
    >
      {all ? '∑' : initials(name)}
    </span>
  );
}

export function StatusDot({ status }: { status: ClientStatus }) {
  return <span className={`dot dot--${status}`} title={STATUS_LABEL[status]} aria-label={STATUS_LABEL[status]} />;
}

export function StatusBadge({ status }: { status: ClientStatus }) {
  return (
    <span className={`badge badge--${status}`}>
      <span className={`dot dot--${status}`} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function CopyButton({ value, label = 'Copia' }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="copy"
      title={label}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

export function Modal({ children, onClose, footer }: { children: ReactNode; onClose: () => void; footer: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__body">{children}</div>
        <div className="modal__foot">{footer}</div>
      </div>
    </div>
  );
}

export function Menu({ trigger, children }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      {trigger(() => setOpen((o) => !o))}
      {open && <div className="menu" role="menu">{children(() => setOpen(false))}</div>}
    </div>
  );
}
