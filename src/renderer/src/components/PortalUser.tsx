import { useState } from 'react';
import { LogOut, ShieldCheck } from 'lucide-react';
import { ROLE_LABEL, usePortalUser } from '@/lib/portal';
import { PortalUsersDialog } from '@/views/PortalUsers';
import { Monogram } from './ui';
import { MyPartnerButton } from './MyPartnerAccount';

/** Solo nel portale web: chi è entrato e con che ruolo, il pannello amministrativo (amministratori) e l'uscita. */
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
        <span className="portal-user__sub">{ROLE_LABEL[user.role]}</span>
      </span>
      <div className="portal-user__actions">
        <MyPartnerButton />
        {user.role === 'admin' && (
          <button className="btn btn--ghost btn--icon" onClick={() => setOpen(true)} title="Pannello amministrativo" aria-label="Pannello amministrativo">
            <ShieldCheck size={16} />
          </button>
        )}
        <a className="btn btn--ghost btn--icon" href="/logout" title={`Esci (${user.upn})`} aria-label="Esci">
          <LogOut size={16} />
        </a>
      </div>
      {open && <PortalUsersDialog me={user.upn} onClose={() => setOpen(false)} />}
    </div>
  );
}
