import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy } from 'lucide-react';
import type { ClientLight, ClientStatus } from '@shared/types';
import { useFocusTrap } from '@/lib/focus';
import { initials, LIGHT_LABEL, STATUS_LABEL } from '@/lib/format';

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

/**
 * Semaforo del cliente: il colore dice come sta, il `title` perché.
 * Lampeggia se l'accesso va rinnovato, è vuoto se il cliente non è mai stato collegato.
 */
export function LightDot({ light, status }: { light: ClientLight; status: ClientStatus }) {
  const lines = [LIGHT_LABEL[light.light], ...light.reasons];
  const mark = status === 'da-ricollegare' ? ' light--relink' : status === 'nuovo' ? ' light--new' : '';
  return <span className={`dot light light--${light.light}${mark}`} role="img" title={lines.join('\n')} aria-label={lines.join(', ')} />;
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

/** Bottone di copia con l'etichetta visibile: dove copiare è l'azione principale (link d'invito, testo della mail). */
export function CopyTextButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn btn--sm"
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />} {done ? 'Copiato' : label}
    </button>
  );
}

/** Dialogo modale, fuori dal flusso della pagina: può aprirsi anche da dentro un pannello o una tabella. */
export function Modal({ children, onClose, footer, className }: { children: ReactNode; onClose: () => void; footer: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box);
  useEffect(() => {
    // in cattura e senza propagare: Esc chiude solo il dialogo, non il pannello che gli sta sotto
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={className ? `modal ${className}` : 'modal'} role="dialog" aria-modal="true" tabIndex={-1} ref={box}>
        <div className="modal__body">{children}</div>
        <div className="modal__foot">{footer}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Menu({ trigger, children }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // allineato a destra del pulsante; se così esce a sinistra (telefono), si sposta di quanto manca
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const r = el.getBoundingClientRect();
    if (r.left < 8) el.style.right = `${((r.left - 8) * el.offsetWidth) / r.width}px`;
  }, [open]);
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
      {open && <div className="menu" role="menu" ref={list}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
