import { useCallback, useEffect, useState } from 'react';
import type { AppInfo, Client, Result, Theme } from '@shared/types';
import { api } from './api';
import { useToast } from '@/components/toasts';

export type Busy = 'consent' | 'login' | 'verify';

/** Stato dell'app: clienti, informazioni, tema, operazioni in corso. */
export function useAppState() {
  const toast = useToast();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [busy, setBusy] = useState<Record<string, Busy | undefined>>({});
  const [theme, setThemeState] = useState<Theme>('system');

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
  }, []);

  useEffect(() => {
    void (async () => {
      const [i, t] = await Promise.all([api.app.info(), api.app.getTheme()]);
      if (i.ok) setInfo(i.data);
      if (t.ok) setThemeState(t.data);
      await refresh();
    })();
    window.addEventListener('g365:clients-changed', refresh);
    return () => window.removeEventListener('g365:clients-changed', refresh);
  }, [refresh]);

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
    async setClientId(v: string): Promise<string | null> {
      const r = await api.app.setClientId(v);
      if (r.ok) {
        setInfo(r.data);
        return null;
      }
      return r.error;
    },
    async add(name: string) {
      const c = unwrap(await api.clients.add(name));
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
