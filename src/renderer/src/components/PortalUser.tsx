import { LogOut, Users } from 'lucide-react';
import { usePortalUser } from '@/lib/portal';
import { Monogram } from './ui';

/** Solo nel portale web: chi è entrato, la gestione degli accessi (amministratori) e l'uscita. */
export function PortalUser() {
  const user = usePortalUser();
  if (!user) return null;
  return (
    <div className="portal-user">
      <Monogram name={user.name || user.upn} />
      <span className="portal-user__who">
        <span className="portal-user__name">{user.name || user.upn}</span>
        <span className="portal-user__sub">{user.role === 'admin' ? 'amministratore' : 'operatore'}</span>
      </span>
      {user.role === 'admin' && (
        <a className="btn btn--ghost btn--icon" href="/utenti" title="Utenti ammessi" aria-label="Utenti ammessi">
          <Users size={16} />
        </a>
      )}
      <a className="btn btn--ghost btn--icon" href="/logout" title={`Esci (${user.upn})`} aria-label="Esci">
        <LogOut size={16} />
      </a>
    </div>
  );
}
