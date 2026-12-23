import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CompanySettings } from '../db/types';
import { can as canDo, type Permission, type Session } from './session';

export type Mode = 'BEGINNER' | 'PRO';
export interface Toast { id: number; text: string; kind: 'ok' | 'error' | 'info' }
interface ConfirmReq { title: string; body?: string; confirm?: string; danger?: boolean; resolve: (v: boolean) => void }

interface AppCtx {
  companyId: string;
  settings: CompanySettings | undefined;
  session: Session;
  mode: Mode;
  setMode: (m: Mode) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  confirm: (title: string, opts?: { body?: string; confirm?: string; danger?: boolean }) => Promise<boolean>;
  switchCompany: (id: string) => void;
  logout: () => void;
  can: (p: Permission) => boolean;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside provider');
  return c;
}

export function readMode(): Mode {
  try { return (localStorage.getItem('tallyo.mode') as Mode) || 'PRO'; } catch { return 'PRO'; }
}

export function AppProvider(props: { companyId: string; settings: CompanySettings | undefined; session: Session; switchCompany: (id: string) => void; logout: () => void; children: ReactNode }) {
  const [mode, setModeState] = useState<Mode>(readMode);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmReq | null>(null);
  const seq = useRef(0);

  const setMode = useCallback((m: Mode) => { setModeState(m); try { localStorage.setItem('tallyo.mode', m); } catch { /* ignore */ } }, []);
  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const n = t === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', n === 'dark');
      try { localStorage.setItem('tallyo.theme', n); } catch { /* ignore */ }
      return n;
    });
  }, []);
  const toast = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  const confirm = useCallback((title: string, opts: { body?: string; confirm?: string; danger?: boolean } = {}) => new Promise<boolean>((resolve) => setConfirmReq({ title, ...opts, resolve })), []);

  const value = useMemo<AppCtx>(() => ({
    companyId: props.companyId, settings: props.settings, session: props.session, mode, setMode, theme, toggleTheme, toast, confirm,
    switchCompany: props.switchCompany, logout: props.logout, can: (p) => canDo(props.session.role, p),
  }), [props.companyId, props.settings, props.session, mode, setMode, theme, toggleTheme, toast, confirm, props.switchCompany, props.logout]);

  return (
    <Ctx.Provider value={value}>
      {props.children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[70] flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} className={`pointer-events-auto max-w-md rounded-xl px-4 py-3 text-sm font-medium shadow-lg ${t.kind === 'error' ? 'bg-coral-600 text-white' : t.kind === 'info' ? 'bg-ink-800 text-white' : 'bg-brand-700 text-white'}`}>
            {t.text}
          </div>
        ))}
      </div>
      {confirmReq && <ConfirmDialog req={confirmReq} onDone={(v) => { confirmReq.resolve(v); setConfirmReq(null); }} />}
    </Ctx.Provider>
  );
}

function ConfirmDialog({ req, onDone }: { req: ConfirmReq; onDone: (v: boolean) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onDone]);
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-ink-950/50 p-4 sm:items-center" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="card w-full max-w-sm p-5">
        <h2 id="confirm-title" className="text-lg font-semibold">{req.title}</h2>
        {req.body && <p className="mt-2 text-sm text-ink-600 dark:text-ink-300">{req.body}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn-secondary" onClick={() => onDone(false)}>Cancel</button>
          <button ref={ref} className={req.danger ? 'btn-danger' : 'btn-primary'} onClick={() => onDone(true)}>{req.confirm ?? 'Confirm'}</button>
        </div>
      </div>
    </div>
  );
}

/** Wrap an async action: errors become toasts, success optionally toasts. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (success) toast(success);
      return r;
    } catch (e) {
      console.warn(e);
      toast((e as Error).message || 'Something went wrong', 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { run, busy };
}
