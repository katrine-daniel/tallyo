import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db, meta } from '../db/db';
import type { Role } from '../db/types';
import { createCompany } from '../services/company';
import { ROLE_DESCRIPTION, ROLE_LABEL, type Session } from '../state/session';
import { Icon, Logo } from '../ui/Icon';
import { DemoTag, ErrorBox } from '../ui/kit';

const ROLES: Role[] = ['OWNER', 'ACCOUNTANT', 'BOOKKEEPER', 'SALES', 'READONLY'];
const ROLE_ICON: Record<Role, string> = { OWNER: 'sparkle', ACCOUNTANT: 'shield', BOOKKEEPER: 'journal', SALES: 'invoice', READONLY: 'eye' };

export default function Login({ onLogin, onSwitch, onReset }: { onLogin: (s: Session) => void; onSwitch: (id: string) => void; onReset: (p: (pct: number, l: string) => void) => Promise<void> }) {
  const users = useLiveQuery(() => db.users.toArray(), []);
  const companies = useLiveQuery(() => meta.companies.toArray(), []);
  const active = useLiveQuery(() => db.settings.get('company'), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [newName, setNewName] = useState('');

  const enter = (role: Role) => {
    const u = users?.find((x) => x.role === role);
    onLogin({ userName: u?.name ?? ROLE_LABEL[role], role });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 via-white to-coral-400/10 dark:from-ink-950 dark:via-ink-950 dark:to-brand-950">
      <div className="mx-auto max-w-5xl px-4 py-10 sm:py-16">
        <div className="mb-10 flex items-center gap-3">
          <Logo className="h-11 w-11" />
          <div>
            <div className="text-2xl font-extrabold tracking-tight">Tallyo</div>
            <div className="text-sm text-ink-500">Accounting for UK small businesses and their advisers</div>
          </div>
          <span className="ml-auto"><DemoTag what="Demo app" /></span>
        </div>
        <div className="grid gap-8 lg:grid-cols-[1.4fr,1fr]">
          <div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Pick a role to explore.</h1>
            <p className="mt-2 max-w-xl text-ink-600 dark:text-ink-300">No passwords: this is a demo login. Everything is fictional and stays in this browser. Each role sees what that person would be allowed to do.</p>
            {error && <div className="mt-4"><ErrorBox error={error} /></div>}
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {ROLES.map((r) => (
                <button key={r} onClick={() => enter(r)} className="card group flex items-start gap-3 p-4 text-left transition hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-md">
                  <span className="rounded-xl bg-brand-50 p-2 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Icon name={ROLE_ICON[r]} /></span>
                  <span>
                    <span className="block font-semibold">Enter as {ROLE_LABEL[r]}</span>
                    <span className="mt-0.5 block text-xs text-ink-500 dark:text-ink-400">{ROLE_DESCRIPTION[r]}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-4">
            <div className="card p-5">
              <h2 className="font-semibold">Company</h2>
              <p className="mt-1 text-sm text-ink-500">Currently open: <b className="text-ink-800 dark:text-ink-100">{active?.name ?? '…'}</b></p>
              {companies && companies.length > 1 && (
                <select className="input mt-3" value={companies.find((c) => c.name === active?.name)?.id} onChange={(e) => onSwitch(e.target.value)} aria-label="Switch company">
                  {companies.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isDemo ? ' (demo)' : ''}</option>)}
                </select>
              )}
              <button className="btn-secondary mt-3 w-full" disabled={!!busy} onClick={async () => {
                setBusy('Resetting'); setError('');
                try { await onReset((p, l) => setBusy(`${l} (${p}%)`)); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
              }}><Icon name="refresh" className="h-4 w-4" />Reset demo data</button>
              {busy && <p className="mt-2 text-xs text-ink-500" role="status">{busy}…</p>}
            </div>
            <form className="card p-5" onSubmit={async (e) => {
              e.preventDefault();
              if (!newName.trim()) { setError('Give the new company a name'); return; }
              setBusy('Creating company');
              try {
                const id = await createCompany(newName.trim(), { plan: 'STARTER' });
                onSwitch(id);
                onLogin({ userName: 'Morgan Ashby', role: 'OWNER' });
              } catch (err) { setError((err as Error).message); } finally { setBusy(null); }
            }}>
              <h2 className="font-semibold">Start a new company</h2>
              <p className="mt-1 text-sm text-ink-500">Opens the full setup wizard with an empty set of books.</p>
              <label className="label mt-3" htmlFor="newco">Company name</label>
              <input id="newco" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Riverside Joinery Ltd" />
              <button className="btn-primary mt-3 w-full" disabled={!!busy}>Create and set up<Icon name="arrowRight" className="h-4 w-4" /></button>
            </form>
          </div>
        </div>
        <p className="mt-12 text-center text-xs text-ink-400">Tallyo is a demonstration. Bank feeds, payments, payroll and HMRC filing are simulated and labelled Demo.</p>
      </div>
    </div>
  );
}
