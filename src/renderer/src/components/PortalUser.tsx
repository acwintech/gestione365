import { useState } from 'react';
import { LogOut, Users } from 'lucide-react';
import { usePortalUser } from '@/lib/portal';
import { PortalUsersDialog } from '@/views/PortalUsers';
import { Monogram } from './ui';

/** Solo nel portale web: chi è entrato, la gestione degli accessi (amministratori) e l'uscita. */
export function PortalUser() {
  const user = usePortalUser();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="portal-user">
      <Monogram name={user.name || user.upn} />
      <span className="portal-user__who">
        <span className="portal-user__name" title={user.upn}>
          {user.name || user.upn}
        </span>
        <span className="portal-user__sub">{user.role === 'admin' ? 'amministratore' : 'operatore'}</span>
      </span>
      {user.role === 'admin' && (
        <button className="btn btn--ghost btn--icon" onClick={() => setOpen(true)} title="Utenti ammessi" aria-label="Utenti ammessi">
          <Users size={16} />
        </button>
      )}
      <a className="btn btn--ghost btn--icon" href="/logout" title={`Esci (${user.upn})`} aria-label="Esci">
        <LogOut size={16} />
      </a>
      {open && <PortalUsersDialog me={user.upn} onClose={() => setOpen(false)} />}
    </div>
  );
}
