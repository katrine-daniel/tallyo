import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ACTIVE_KEY, db, meta, useCompanyDb } from './db/db';
import { seedDemoCompany } from './seed/demo';
import { runRecurring } from './services/recurring';
import { deleteCompany } from './services/company';
import { AppProvider } from './state/app';
import { getSession, setSession, type Session } from './state/session';
import { Logo } from './ui/Icon';
import { Layout } from './ui/Layout';
import { ErrorBox } from './ui/kit';
import Login from './pages/Login';
import Setup from './pages/Setup';
import Dashboard from './pages/Dashboard';
import Contacts, { ContactDetail } from './pages/Contacts';
import Products from './pages/Products';
import DocList from './pages/DocList';
import DocEdit from './pages/DocEdit';
import DocView from './pages/DocView';
import Recurring from './pages/Recurring';
import Expenses from './pages/Expenses';
import Bank, { BankAccountPage } from './pages/Bank';
import BankRules from './pages/BankRules';
import Journals, { JournalEdit, JournalView } from './pages/Journals';
import Reports, { ReportPage } from './pages/Reports';
import Vat from './pages/Vat';
import Assets from './pages/Assets';
import Projects from './pages/Projects';
import Budgets from './pages/Budgets';
import Payroll from './pages/Payroll';
import Settings from './pages/Settings';
import Audit from './pages/Audit';
import Practice from './pages/Practice';
import Plans from './pages/Plans';
import Adviser from './pages/Adviser';
import Accounts from './pages/Accounts';
import NotFound from './pages/NotFound';

function Splash({ label, pct, error }: { label: string; pct?: number; error?: string }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-5 p-6 text-center">
      <Logo className="h-14 w-14" />
      <div>
        <div className="text-xl font-bold">Tallyo</div>
        <div className="mt-1 text-sm text-ink-500" role="status">{label}</div>
      </div>
      {pct !== undefined && (
        <div className="h-2 w-64 overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Preparing demo data">
          <div className="h-full bg-brand-600 transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}
      {error && <div className="max-w-md"><ErrorBox error={error} /><button className="btn-secondary mt-3" onClick={() => location.reload()}>Try again</button></div>}
    </div>
  );
}

export async function resetDemo(onProgress: (p: number, l: string) => void): Promise<string> {
  const demos = await meta.companies.filter((c) => c.isDemo).toArray();
  for (const d of demos) await deleteCompany(d.id);
  const id = await seedDemoCompany(onProgress);
  localStorage.setItem(ACTIVE_KEY, id);
  return id;
}

let bootPromise: Promise<string> | null = null;
/** Open (or create) the active company once, even under React StrictMode double effects. */
function bootCompany(onProgress: (p: number, l: string) => void): Promise<string> {
  bootPromise ??= (async () => {
    const companies = await meta.companies.toArray();
    let id = localStorage.getItem(ACTIVE_KEY);
    if (!id || !companies.some((c) => c.id === id)) {
      id = companies[0]?.id ?? null;
      if (!id) id = await seedDemoCompany(onProgress);
      localStorage.setItem(ACTIVE_KEY, id);
    }
    useCompanyDb(id);
    await db.open();
    await meta.companies.update(id, { lastOpened: new Date().toISOString() });
    return id;
  })();
  return bootPromise;
}

export default function App() {
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [boot, setBoot] = useState<{ label: string; pct?: number; error?: string }>({ label: 'Opening your books' });
  const [session, setSess] = useState<Session | null>(getSession());

  useEffect(() => {
    (async () => {
      try {
        const id = await bootCompany((pct, label) => setBoot({ label: `Preparing a fictional demo company: ${label.toLowerCase()}`, pct }));
        setCompanyId(id);
      } catch (e) {
        setBoot({ label: 'Could not open the database', error: (e as Error).message + '. Your browser may be blocking storage (private mode?).' });
      }
    })();
  }, []);

  const switchCompany = useCallback(async (id: string) => {
    localStorage.setItem(ACTIVE_KEY, id);
    useCompanyDb(id);
    await db.open();
    await meta.companies.update(id, { lastOpened: new Date().toISOString() });
    setCompanyId(id);
  }, []);
  const logout = useCallback(() => { setSession(null); setSess(null); }, []);

  if (!companyId) return <Splash {...boot} />;
  if (!session) return <Login onLogin={(s) => { setSession(s); setSess(s); }} onSwitch={switchCompany} onReset={async (p) => { const id = await resetDemo(p); await switchCompany(id); }} />;
  return <Company key={companyId} companyId={companyId} session={session} switchCompany={switchCompany} logout={logout} />;
}

function Company({ companyId, session, switchCompany, logout }: { companyId: string; session: Session; switchCompany: (id: string) => void; logout: () => void }) {
  const settings = useLiveQuery(() => db.settings.get('company'), [companyId]);
  const loc = useLocation();
  const nav = useNavigate();
  const setupDone = settings && (settings.isDemo || settings.setup.done);

  useEffect(() => {
    if (!settings || session.role === 'READONLY' || session.role === 'SALES') return;
    const key = `tallyo.recurring.${companyId}.${new Date().toDateString()}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    runRecurring().catch(() => { /* surfaced on the recurring page */ });
  }, [settings, companyId, session.role]);

  useEffect(() => {
    if (settings && !setupDone && !loc.pathname.startsWith('/setup')) nav('/setup', { replace: true });
  }, [settings, setupDone, loc.pathname, nav]);

  if (!settings) return <Splash label="Loading company" />;
  return (
    <AppProvider companyId={companyId} settings={settings} session={session} switchCompany={switchCompany} logout={logout}>
      <Routes>
        <Route path="/setup/*" element={<Setup />} />
        <Route element={<Layout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/contacts/:id" element={<ContactDetail />} />
          <Route path="/products" element={<Products />} />
          <Route path="/docs/:kind" element={<DocList />} />
          <Route path="/docs/:kind/new" element={<DocEdit />} />
          <Route path="/docs/:kind/:id/edit" element={<DocEdit />} />
          <Route path="/docs/:kind/:id" element={<DocView />} />
          <Route path="/recurring" element={<Recurring />} />
          <Route path="/expenses" element={<Expenses />} />
          <Route path="/bank" element={<Bank />} />
          <Route path="/bank/rules" element={<BankRules />} />
          <Route path="/bank/:id" element={<BankAccountPage />} />
          <Route path="/journals" element={<Journals />} />
          <Route path="/journals/new" element={<JournalEdit />} />
          <Route path="/journals/:id" element={<JournalView />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/reports/:report" element={<ReportPage />} />
          <Route path="/vat" element={<Vat />} />
          <Route path="/assets" element={<Assets />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/budgets" element={<Budgets />} />
          <Route path="/payroll" element={<Payroll />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/adviser" element={<Adviser />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/practice" element={<Practice />} />
          <Route path="/plans" element={<Plans />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AppProvider>
  );
}
