import { useEffect, useMemo, useRef, useState } from 'react';
import { Monitor, Moon, Plus, Search, Settings, Sun } from 'lucide-react';
import type { Client, Theme } from '@shared/types';
import { useClientLights } from '@/lib/lights';
import { LightDot, Monogram } from './ui';
import { isPortal } from '@/lib/portal';
import { PortalUser } from './PortalUser';

const THEME_NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: 'Tema: come il sistema', light: 'Tema: chiaro', dark: 'Tema: scuro' };

interface Props {
  clients: Client[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onNew: () => void;
  onSettings: () => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
}

export function Sidebar({ clients, selected, onSelect, onNew, onSettings, theme, onTheme }: Props) {
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const lights = useClientLights(clients);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return clients;
    return clients.filter((c) => [c.name, c.tenantName, c.tenantDomain, c.upn].some((v) => v?.toLowerCase().includes(s)));
  }, [clients, q]);

  // «da sistemare» solo i clienti col semaforo rosso; un avviso è «da migliorare»
  let red = 0;
  let amber = 0;
  for (const l of lights.values()) {
    if (l.light === 'crit') red++;
    else if (l.light === 'warn') amber++;
  }
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  return (
    <aside className="sidebar">
      <div className="sidebar__top drag">
        <button className="btn btn--ghost btn--icon no-drag" onClick={() => onTheme(THEME_NEXT[theme])} title={THEME_LABEL[theme]} aria-label={THEME_LABEL[theme]}>
          <ThemeIcon size={17} />
        </button>
        <button className="btn btn--ghost btn--icon no-drag" onClick={onSettings} title="Impostazioni" aria-label="Impostazioni">
          <Settings size={17} />
        </button>
      </div>

      <div className="wordmark drag">
        <span className="wordmark__name">Gestione</span>
        <span className="wordmark__num">365</span>
      </div>

      <div className="search">
        <Search size={14} />
        <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca cliente o dominio" aria-label="Cerca cliente" onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
        <span className="kbd">⌘K</span>
      </div>

      <nav className="nav" aria-label="Clienti">
        <button className="nav-item nav-item--all" aria-current={selected === null} onClick={() => onSelect(null)}>
          <Monogram name="" all />
          <span>
            <div className="nav-item__name">Tutti i clienti</div>
            <div className="nav-item__sub" title={red && amber ? `${red} da sistemare · ${amber} da migliorare` : undefined}>
              {red ? `${red} da sistemare` : amber ? `${amber} da migliorare` : 'nessuna segnalazione'}
            </div>
          </span>
          <span className="nav-item__count">{clients.length}</span>
        </button>

        <div className="nav__label">
          <span className="eyebrow">Registro</span>
          {q && <span className="eyebrow">{filtered.length}</span>}
        </div>

        {filtered.map((c, i) => (
          <button key={c.id} className="nav-item" style={{ '--i': i } as React.CSSProperties} aria-current={selected === c.id} onClick={() => onSelect(c.id)}>
            <Monogram name={c.name} />
            <span style={{ minWidth: 0 }}>
              <div className="nav-item__name">{c.name}</div>
              <div className="nav-item__sub">{c.tenantDomain?.replace('.onmicrosoft.com', '') ?? 'non collegato'}</div>
            </span>
            <LightDot light={lights.get(c.id)!} status={c.status} />
          </button>
        ))}
        {q && !filtered.length && <div className="nav-empty">Nessun cliente corrisponde a «{q}».</div>}
      </nav>

      <div className="sidebar__foot">
        {/* nel portale i clienti arriveranno da Partner Center (GDAP), non si aggiungono a mano */}
        {!isPortal && (
          <button className="btn-new" onClick={onNew} title="Nuovo cliente (⌘N)">
            <Plus size={15} /> Nuovo cliente
          </button>
        )}
        {isPortal && <PortalUser />}
      </div>
    </aside>
  );
}
