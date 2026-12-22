import { useEffect, useMemo, useRef, useState } from 'react';
import { Handshake, Monitor, Moon, Plus, Search, Settings, ShieldCheck, Sun } from 'lucide-react';
import { attentionCount, usePartner } from '@/lib/partner';
import type { Client, Theme } from '@shared/types';
import { useClientLights } from '@/lib/lights';
import { LightDot, Monogram } from './ui';
import { isPortal, useCan } from '@/lib/portal';
import { PortalUser } from './PortalUser';

/** Il tasto delle scorciatoie: ⌘ sul Mac, Ctrl altrove (nel portale si entra anche da Windows). */
const isMac = /mac|iphone|ipad/i.test(navigator.platform);

const THEME_NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: 'Tema: come il sistema', light: 'Tema: chiaro', dark: 'Tema: scuro' };

interface Props {
  clients: Client[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** la pagina aperta al posto di un cliente (null: c'è un cliente aperto) */
  page: 'tutti' | 'gdap' | 'admin' | null;
  onGdap: () => void;
  /** solo nel portale, solo per gli amministratori */
  onAdmin?: () => void;
  onNew: () => void;
  onSettings: () => void;
  /** La scorciatoia di ricerca: con poco spazio la barra va prima aperta. */
  onSearch: () => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
}

export function Sidebar({ clients, selected, onSelect, page, onGdap, onAdmin, onNew, onSettings, onSearch, theme, onTheme }: Props) {
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const lights = useClientLights(clients);
  const partner = usePartner();
  const canAdd = useCan('operator');
  const attention = attentionCount(partner.overview) + (partner.status?.relink ? 1 : 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onSearch();
        // dopo il disegno: una barra ancora nascosta non prende il fuoco
        requestAnimationFrame(() => searchRef.current?.select());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSearch]);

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
    <aside className="sidebar" id="barra">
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
        <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca cliente" title="Per nome o dominio" aria-label="Cerca cliente per nome o dominio" onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
        <span className="kbd">{isMac ? '⌘K' : 'Ctrl K'}</span>
      </div>

      <nav className="nav" aria-label="Clienti">
        <button className="nav-item nav-item--all" aria-current={page === 'tutti'} onClick={() => onSelect(null)}>
          <Monogram name="" all />
          <span>
            <div className="nav-item__name">Tutti i clienti</div>
            <div className="nav-item__sub" title={red && amber ? `${red} da sistemare · ${amber} da migliorare` : undefined}>
              {red ? `${red} da sistemare` : amber ? `${amber} da migliorare` : 'nessuna segnalazione'}
            </div>
          </span>
          <span className="nav-item__count">{clients.length}</span>
        </button>
        <button className="nav-item nav-item--all" aria-current={page === 'gdap'} onClick={onGdap}>
          <span className="mono-tile mono-tile--all" aria-hidden>
            <Handshake size={15} />
          </span>
          <span>
            <div className="nav-item__name">Accesso partner</div>
            <div className="nav-item__sub">
              {partner.status && !partner.status.upn
                ? 'GDAP da collegare'
                : partner.overview?.newClients
                  ? `${partner.overview.newClients === 1 ? '1 cliente nuovo' : `${partner.overview.newClients} clienti nuovi`}`
                  : attention
                    ? `${attention} da guardare`
                    : 'relazioni GDAP'}
            </div>
          </span>
          {attention > 0 && <span className="nav-item__count nav-gdap__count">{attention}</span>}
        </button>
        {onAdmin && (
          <button className="nav-item nav-item--all" aria-current={page === 'admin'} onClick={onAdmin}>
            <span className="mono-tile mono-tile--all" aria-hidden>
              <ShieldCheck size={15} />
            </span>
            <span style={{ minWidth: 0 }}>
              <div className="nav-item__name">Amministrazione</div>
              <div className="nav-item__sub ellipsis">utenti e registro</div>
            </span>
          </button>
        )}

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
        {/* nel portale un cliente nuovo è sempre GDAP: lo aggiunge un amministratore, con il tenant */}
        {canAdd && (
          <button className="btn-new" onClick={onNew} title={isPortal ? 'Nuovo cliente GDAP' : 'Nuovo cliente (⌘N)'}>
            <Plus size={15} /> Nuovo cliente
          </button>
        )}
        {isPortal && <PortalUser />}
      </div>
    </aside>
  );
}
