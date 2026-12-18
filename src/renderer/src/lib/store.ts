import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_TEXT_SIZE, type AppInfo, type Client, type Result, type Theme, type Thresholds } from '@shared/types';
import { api } from './api';
import { reloadClient } from './tenant';
import { useToast } from '@/components/toasts';

/** Il rinnovo degli accessi parte una volta sola per avvio (in sviluppo StrictMode ripete gli effetti). */
let renewed = false;

export type Busy = 'consent' | 'login' | 'verify';

/** Stato dell'app: clienti, informazioni, tema, operazioni in corso. */
export function useAppState() {
  const toast = useToast();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [busy, setBusy] = useState<Record<string, Busy | undefined>>({});
  const [theme, setThemeState] = useState<Theme>('system');
  const [textSize, setTextSizeState] = useState<number>(DEFAULT_TEXT_SIZE);

  const unwrap = useCallback(
    <T,>(r: Result<T>, okText?: string): T | undefined => {
      if (r.ok) {
        if (okText) toast('ok', okText);
        return r.data;
      }
      toast('err', r.error);
      return undefined;
    },
    [toast],
  );

  const refresh = useCallback(async () => {
    const r = await api.clients.list();
    if (r.ok) setClients(r.data);
    return r.ok ? r.data : null;
  }, []);

  useEffect(() => {
    void (async () => {
      const [i, t, z] = await Promise.all([api.app.info(), api.app.getTheme(), api.app.getTextSize()]);
      if (i.ok) setInfo(i.data);
      if (t.ok) setThemeState(t.data);
      if (z.ok) setTextSizeState(z.data);
      const before = await refresh();
      if (!before || renewed) return;
      renewed = true;
      // rinnovo silenzioso: si dice qualcosa solo se un cliente che era collegato non lo è più
      const r = await api.clients.renewAll();
      if (!r.ok) return;
      setClients(r.data);
      const lost = r.data.filter((c) => c.status === 'da-ricollegare' && before.some((b) => b.id === c.id && b.status === 'collegato')).length;
      if (lost) toast('err', lost === 1 ? '1 cliente da ricollegare' : `${lost} clienti da ricollegare`);
    })();
    window.addEventListener('g365:clients-changed', refresh);
    return () => window.removeEventListener('g365:clients-changed', refresh);
  }, [refresh, toast]);

  const replace = (c: Client) => setClients((cs) => cs?.map((x) => (x.id === c.id ? c : x)) ?? null);

  const run = async (id: string, kind: Busy, fn: () => Promise<Result<Client>>, okText: string) => {
    setBusy((b) => ({ ...b, [id]: kind }));
    try {
      const r = await fn();
      if (r.ok) {
        replace(r.data);
        if (r.data.status === 'collegato') toast('ok', okText);
        else if (r.data.lastError) toast('err', r.data.lastError);
      } else {
        if (r.code !== 'cancelled') toast('err', r.error);
        await refresh(); // lo stato può essere cambiato (es. da-ricollegare)
      }
    } finally {
      setBusy((b) => ({ ...b, [id]: undefined }));
    }
  };

  return {
    info,
    clients,
    busy,
    theme,
    async setTheme(t: Theme) {
      setThemeState(t);
      await api.app.setTheme(t);
    },
    textSize,
    async setTextSize(f: number) {
      const r = await api.app.setTextSize(f);
      if (r.ok) setTextSizeState(r.data);
    },
    async setClientId(v: string): Promise<string | null> {
      const r = await api.app.setClientId(v);
      if (r.ok) {
        setInfo(r.data);
        return null;
      }
      return r.error;
    },
    async add(name: string, tenant?: string) {
      const c = unwrap(await api.clients.add(name, tenant));
      if (c) setClients((cs) => [...(cs ?? []), c].sort((a, b) => a.name.localeCompare(b.name, 'it')));
      return c;
    },
    async rename(id: string, name: string) {
      const c = unwrap(await api.clients.rename(id, name), 'Nome aggiornato');
      if (c) replace(c);
    },
    async remove(id: string) {
      const ok = unwrap(await api.clients.remove(id), 'Cliente rimosso, con i suoi accessi');
      if (ok) setClients((cs) => cs?.filter((c) => c.id !== id) ?? null);
      return !!ok;
    },
    /** Soglie del cliente (null = predefinite). Restituisce l'errore da mostrare, o null se è andata. */
    async setThresholds(id: string, values: Thresholds | null): Promise<string | null> {
      const r = await api.clients.setThresholds(id, values);
      if (!r.ok) return r.error;
      replace(r.data);
      toast('ok', values ? 'Soglie salvate' : 'Soglie predefinite ripristinate');
      void reloadClient(id);
      return null;
    },
    consent: (id: string) => run(id, 'consent', () => api.clients.consent(id), 'Consenso concesso, cliente collegato'),
    login: (id: string) => run(id, 'login', () => api.clients.login(id), 'Cliente collegato'),
    verify: (id: string) => run(id, 'verify', () => api.clients.verify(id), 'Connessione attiva'),
  };
}

export type AppState = ReturnType<typeof useAppState>;

/** Applica il tema all'<html>, seguendo il sistema se 'system'. */
export function useThemeAttr(theme: Theme) {
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}
