// Pulsanti accanto a una segnalazione: «Sistema» apre l'azione guidata della console già compilata,
// «Apri nel portale» la pagina del portale Microsoft dove si corregge, già autenticata sul cliente.
import { ArrowUpRight, Wrench } from 'lucide-react';
import type { Fix } from '@core/fixes';
import { actionById } from '@core/actions';
import { api } from '@/lib/api';
import { openConsoleAction } from '@/lib/console';
import { useCan } from '@/lib/portal';
import { useToast } from './toasts';

export function FixButtons({ clientId, fix }: { clientId: string; fix: Fix | null }) {
  const toast = useToast();
  const canWork = useCan('operator'); // «Sistema» finisce in un comando della Console
  if (!fix) return null;
  const action = fix.action ? actionById(fix.action.id) : undefined;
  return (
    <>
      {canWork && action && fix.action && (
        <button className="fix__btn" title={`Console: ${action.title}`} onClick={() => openConsoleAction(clientId, fix.action!.id, fix.action!.params)}>
          <Wrench size={11} /> Sistema
        </button>
      )}
      {fix.portal && (
        <button
          className="fix__btn"
          title={`Apre ${new URL(fix.portal.url).hostname} nella sessione del cliente`}
          onClick={async () => {
            const r = await api.portals.openUrl(clientId, fix.portal!.url);
            if (!r.ok) toast('err', r.error);
          }}
        >
          <ArrowUpRight size={11} /> {fix.portal.label}
        </button>
      )}
    </>
  );
}
