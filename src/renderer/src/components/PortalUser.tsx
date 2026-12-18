import { LogOut, ShieldCheck } from 'lucide-react';
import { OPEN_ADMIN, ROLE_LABEL, usePortalUser } from '@/lib/portal';
import { Monogram } from './ui';
import { MyPartnerButton } from './MyPartnerAccount';

/** Solo nel portale web: chi è entrato e con che ruolo, l'account partner, la pagina Amministrazione (amministratori) e l'uscita. */
export function PortalUser() {
  const user = usePortalUser();
  if (!user) return null;
  return (
    <div className="portal-user">
      <Monogram name={user.name || user.upn} />
      <span className="portal-user__who">
        <span className="portal-user__name" title={user.upn}>
          {user.name || user.upn}
        </span>
        <span className="portal-user__sub">{ROLE_LABEL[user.role]}</span>
      </span>
      <div className="portal-user__actions">
        <MyPartnerButton />
        {user.role === 'admin' && (
          <button className="btn btn--ghost btn--icon" onClick={() => window.dispatchEvent(new Event(OPEN_ADMIN))} title="Amministrazione" aria-label="Amministrazione">
            <ShieldCheck size={16} />
          </button>
        )}
        <a className="btn btn--ghost btn--icon" href="/logout" title={`Esci (${user.upn})`} aria-label="Esci">
          <LogOut size={16} />
        </a>
      </div>
    </div>
  );
}
