import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { db, meta } from '../db/db';
import { useApp } from '../state/app';
import { ROLE_LABEL, type Permission } from '../state/session';
import { Icon, Logo } from './Icon';
import { DemoTag, Modal } from './kit';

interface NavItem { to: string; label: string; icon: string; pro?: boolean; perm?: Permission }
interface NavGroup { label: string; items: NavItem[] }

export const NAV: NavGroup[] = [
  { label: '', items: [{ to: '/dashboard', label: 'Dashboard', icon: 'home' }] },
  { label: 'Sales', items: [
    { to: '/docs/INV', label: 'Invoices', icon: 'invoice' },
    { to: '/docs/QUOTE', label: 'Quotes', icon: 'file', pro: true },
    { to: '/docs/SCN', label: 'Credit notes', icon: 'undo', pro: true },
    { to: '/recurring', label: 'Recurring', icon: 'repeat', pro: true },
  ] },
  { label: 'Purchases', items: [
    { to: '/docs/BILL', label: 'Bills', icon: 'bill' },
    { to: '/docs/PO', label: 'Purchase orders', icon: 'list', pro: true },
    { to: '/docs/PCN', label: 'Supplier credits', icon: 'undo', pro: true },
    { to: '/expenses', label: 'Expenses', icon: 'receipt' },
  ] },
  { label: 'Money', items: [
    { to: '/bank', label: 'Bank accounts', icon: 'bank' },
    { to: '/bank/rules', label: 'Bank rules', icon: 'split', pro: true },
    { to: '/journals', label: 'Manual journals', icon: 'journal', pro: true, perm: 'journals' },
  ] },
  { label: 'Records', items: [
    { to: '/contacts', label: 'Contacts', icon: 'users' },
    { to: '/products', label: 'Products & stock', icon: 'box' },
    { to: '/projects', label: 'Projects & time', icon: 'briefcase', pro: true },
  ] },
  { label: 'Reporting', items: [
    { to: '/reports', label: 'Reports', icon: 'chart' },
    { to: '/vat', label: 'VAT returns', icon: 'percent', pro: true },
    { to: '/budgets', label: 'Budgets', icon: 'target', pro: true },
  ] },
  { label: 'Advanced', items: [
    { to: '/assets', label: 'Fixed assets', icon: 'building', pro: true },
    { to: '/payroll', label: 'Payroll', icon: 'wallet', pro: true, perm: 'payroll' },
    { to: '/accounts', label: 'Chart of accounts', icon: 'layers', pro: true },
    { to: '/adviser', label: 'Period lock & year end', icon: 'lock', pro: true },
    { to: '/audit', label: 'Audit log', icon: 'shield', pro: true },
    { to: '/practice', label: 'Practice view', icon: 'grid', pro: true },
  ] },
];

const QUICK: { label: string; to: string; key: string; perm: Permission }[] = [
  { label: 'Invoice', to: '/docs/INV/new', key: 'i', perm: 'sales' },
  { label: 'Quote', to: '/docs/QUOTE/new', key: 'q', perm: 'sales' },
  { label: 'Bill', to: '/docs/BILL/new', key: 'b', perm: 'purchases' },
  { label: 'Expense', to: '/expenses?new=1', key: 'e', perm: 'purchases' },
  { label: 'Contact', to: '/contacts?new=1', key: 'c', perm: 'contacts' },
  { label: 'Manual journal', to: '/journals/new', key: 'j', perm: 'journals' },
];

export function Layout() {
  const app = useApp();
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [quick, setQuick] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const companies = useLiveQuery(() => meta.companies.toArray(), []);
  const gPending = useRef(false);

  useEffect(() => setDrawer(false), [loc.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (!typing && e.key === '/')) { e.preventDefault(); setPalette(true); return; }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?') { setHelp(true); return; }
      if (gPending.current) {
        gPending.current = false;
        const map: Record<string, string> = { d: '/dashboard', i: '/docs/INV', b: '/docs/BILL', k: '/bank', r: '/reports', c: '/contacts', v: '/vat', s: '/settings', e: '/expenses' };
        if (map[e.key]) nav(map[e.key]);
        return;
      }
      if (e.key === 'g') { gPending.current = true; setTimeout(() => (gPending.current = false), 1200); return; }
      if (e.key === 'n') { setQuick(true); return; }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav]);

  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => (app.mode === 'PRO' || !i.pro) && (!i.perm || app.can(i.perm))) })).filter((g) => g.items.length);

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 py-4">
        <Logo className="h-8 w-8" />
        <span className="text-lg font-extrabold tracking-tight">Tallyo</span>
        <span className="ml-auto"><DemoTag /></span>
      </div>
      <div className="px-3 pb-3">
        <label className="sr-only" htmlFor="company-switch">Company</label>
        <select id="company-switch" className="input text-sm font-semibold" value={app.companyId} onChange={(e) => app.switchCompany(e.target.value)}>
          {(companies ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.isDemo ? ' (demo)' : ''}</option>)}
        </select>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {groups.map((g) => (
          <div key={g.label || 'main'}>
            {g.label && <div className="px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-ink-400">{g.label}</div>}
            <ul className="space-y-0.5">
              {g.items.map((i) => (
                <li key={i.to}>
                  <NavLink to={i.to} end={i.to === '/bank'} className={({ isActive }) => `flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm font-medium transition ${isActive ? 'bg-brand-50 text-brand-800 dark:bg-brand-900/40 dark:text-brand-200' : 'text-ink-700 hover:bg-ink-100 dark:text-ink-300 dark:hover:bg-ink-800'}`}>
                    <Icon name={i.icon} className="h-[18px] w-[18px] shrink-0" />{i.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-ink-200 p-3 dark:border-ink-800">
        <div className="mb-2 rounded-lg bg-ink-100 p-1 dark:bg-ink-800" role="group" aria-label="Interface mode">
          <div className="grid grid-cols-2 gap-1">
            {(['BEGINNER', 'PRO'] as const).map((m) => (
              <button key={m} aria-pressed={app.mode === m} onClick={() => app.setMode(m)} className={`rounded-md px-2 py-1 text-xs font-semibold ${app.mode === m ? 'bg-white text-ink-900 shadow-sm dark:bg-ink-950 dark:text-white' : 'text-ink-500'}`}>
                {m === 'BEGINNER' ? 'Beginner' : 'Professional'}
              </button>
            ))}
          </div>
        </div>
        <NavLink to="/settings" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-700 hover:bg-ink-100 dark:text-ink-300 dark:hover:bg-ink-800"><Icon name="settings" className="h-[18px] w-[18px]" />Settings</NavLink>
        <NavLink to="/plans" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-700 hover:bg-ink-100 dark:text-ink-300 dark:hover:bg-ink-800"><Icon name="sparkle" className="h-[18px] w-[18px]" />Plan & billing</NavLink>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[90] focus:rounded focus:bg-white focus:px-3 focus:py-2">Skip to content</a>
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 border-r border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900 lg:block">{sidebar}</aside>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/50" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-white shadow-xl dark:bg-ink-900">{sidebar}</aside>
        </div>
      )}
      <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-ink-200 bg-white/90 px-3 py-2 backdrop-blur dark:border-ink-800 dark:bg-ink-950/90 sm:px-5 no-print">
        <button className="btn-ghost p-2 lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu"><Icon name="menu" /></button>
        <button onClick={() => setPalette(true)} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-left text-sm text-ink-500 hover:border-ink-300 dark:border-ink-800 dark:bg-ink-900 sm:max-w-md" aria-label="Search">
          <Icon name="search" className="h-4 w-4 shrink-0" /><span className="truncate">Search contacts, invoices, accounts…</span>
          <kbd className="ml-auto hidden rounded border border-ink-300 px-1.5 text-[11px] sm:inline dark:border-ink-700">/</kbd>
        </button>
        <div className="relative">
          <button className="btn-primary px-3" onClick={() => setQuick((q) => !q)} aria-haspopup="menu" aria-expanded={quick}><Icon name="plus" className="h-4 w-4" /><span className="hidden sm:inline">New</span></button>
          {quick && <QuickMenu onClose={() => setQuick(false)} />}
        </div>
        <button className="btn-ghost p-2" onClick={app.toggleTheme} aria-label={app.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}><Icon name={app.theme === 'dark' ? 'sun' : 'moon'} /></button>
        <button className="btn-ghost hidden p-2 sm:inline-flex" onClick={() => setHelp(true)} aria-label="Keyboard shortcuts"><Icon name="keyboard" /></button>
        <UserMenu />
      </header>
      <main id="main" className="mx-auto max-w-7xl px-3 py-5 sm:px-6 sm:py-6">
        <Outlet />
      </main>
      {palette && <SearchPalette onClose={() => setPalette(false)} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </div>
  );
}

function QuickMenu({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      const q = QUICK.find((x) => x.key === e.key && app.can(x.perm));
      if (q && !(e.target as HTMLElement).matches('input,textarea,select')) { e.preventDefault(); nav(q.to); onClose(); }
    };
    setTimeout(() => document.addEventListener('mousedown', close));
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [onClose, nav, app]);
  const items = QUICK.filter((q) => app.can(q.perm));
  return (
    <div ref={ref} role="menu" className="card absolute right-0 top-11 z-50 w-56 p-1.5">
      {items.length === 0 && <p className="p-2 text-sm text-ink-500">Your role cannot create records.</p>}
      {items.map((q) => (
        <button key={q.to} role="menuitem" className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-100 dark:hover:bg-ink-800" onClick={() => { nav(q.to); onClose(); }}>
          {q.label}<kbd className="rounded border border-ink-300 px-1.5 text-[11px] text-ink-500 dark:border-ink-700">{q.key}</kbd>
        </button>
      ))}
    </div>
  );
}

function UserMenu() {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const initials = app.session.userName.split(' ').map((x) => x[0]).join('').slice(0, 2);
  return (
    <div className="relative">
      <button className="flex items-center gap-2 rounded-full p-0.5 pr-2 hover:bg-ink-100 dark:hover:bg-ink-800" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Account menu">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-coral-400 text-xs font-bold text-white">{initials}</span>
        <span className="hidden text-left text-xs leading-tight md:block"><span className="block font-semibold">{app.session.userName}</span><span className="text-ink-500">{ROLE_LABEL[app.session.role]}</span></span>
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 top-11 z-50 w-56 p-1.5" onMouseLeave={() => setOpen(false)}>
          <div className="px-3 py-2 text-xs text-ink-500">Signed in (demo) as <b>{ROLE_LABEL[app.session.role]}</b></div>
          <button role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-ink-100 dark:hover:bg-ink-800" onClick={() => { setOpen(false); app.logout(); }}><Icon name="logout" className="h-4 w-4" />Switch role / sign out</button>
        </div>
      )}
    </div>
  );
}

interface Hit { label: string; sub: string; to: string; group: string }

function SearchPalette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const app = useApp();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const data = useLiveQuery(async () => ({
    contacts: await db.contacts.toArray(), docs: await db.docs.toArray(), accounts: await db.accounts.toArray(), items: await db.items.toArray(),
  }), []);
  const hits = useMemo<Hit[]>(() => {
    const n = q.trim().toLowerCase();
    const pages = NAV.flatMap((g) => g.items).filter((i) => app.mode === 'PRO' || !i.pro).map((i) => ({ label: i.label, sub: 'Go to page', to: i.to, group: 'Pages' }));
    if (!n) return pages.slice(0, 8);
    if (!data) return [];
    const out: Hit[] = [];
    out.push(...pages.filter((p) => p.label.toLowerCase().includes(n)));
    const cname = new Map(data.contacts.map((c) => [c.id, c.name]));
    out.push(...data.contacts.filter((c) => c.name.toLowerCase().includes(n) || c.email?.toLowerCase().includes(n)).slice(0, 6).map((c) => ({ label: c.name, sub: c.isCustomer ? 'Customer' : 'Supplier', to: `/contacts/${c.id}`, group: 'Contacts' })));
    out.push(...data.docs.filter((d) => d.number.toLowerCase().includes(n) || d.reference?.toLowerCase().includes(n) || cname.get(d.contactId)?.toLowerCase().includes(n) || (d.total / 100).toFixed(2).includes(n)).slice(0, 8).map((d) => ({ label: `${d.number} · ${cname.get(d.contactId) ?? ''}`, sub: `${(d.total / 100).toFixed(2)} ${d.currency} · ${d.status.toLowerCase()}`, to: `/docs/${d.kind}/${d.id}`, group: 'Documents' })));
    out.push(...data.accounts.filter((a) => a.name.toLowerCase().includes(n) || a.code.startsWith(n)).slice(0, 5).map((a) => ({ label: `${a.code} ${a.name}`, sub: 'Account transactions', to: `/reports/general-ledger?account=${a.id}`, group: 'Accounts' })));
    out.push(...data.items.filter((i) => i.name.toLowerCase().includes(n) || i.code.toLowerCase().includes(n)).slice(0, 5).map((i) => ({ label: `${i.code} ${i.name}`, sub: 'Product', to: `/products?item=${i.id}`, group: 'Products' })));
    return out;
  }, [q, data, app.mode]);
  useEffect(() => setSel(0), [q]);
  const go = (h?: Hit) => { if (h) { nav(h.to); onClose(); } };
  return (
    <Modal title="Search" onClose={onClose}>
      <input className="input mb-3" autoFocus placeholder="Type to search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search everything"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
          if (e.key === 'Enter') go(hits[sel]);
        }} />
      {hits.length === 0 ? <p className="py-6 text-center text-sm text-ink-500">{data ? 'No results' : 'Searching…'}</p> : (
        <ul className="max-h-80 overflow-y-auto" role="listbox" aria-label="Results">
          {hits.map((h, i) => (
            <li key={h.group + h.to + i} role="option" aria-selected={i === sel}>
              <button className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm ${i === sel ? 'bg-brand-50 dark:bg-brand-900/40' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`} onMouseEnter={() => setSel(i)} onClick={() => go(h)}>
                <span className="min-w-0"><span className="block truncate font-medium">{h.label}</span><span className="text-xs text-ink-500">{h.sub}</span></span>
                <span className="shrink-0 text-[11px] uppercase text-ink-400">{h.group}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ['/ or Ctrl+K', 'Search everything'], ['n', 'New… (then i, q, b, e, c, j)'], ['g then d', 'Dashboard'], ['g then i', 'Invoices'], ['g then b', 'Bills'],
    ['g then k', 'Bank accounts'], ['g then r', 'Reports'], ['g then c', 'Contacts'], ['g then e', 'Expenses'], ['g then v', 'VAT'], ['g then s', 'Settings'], ['?', 'This help'], ['Esc', 'Close dialogs'],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 text-sm">
        {rows.map(([k, v]) => [<dt key={k}><kbd className="rounded border border-ink-300 px-1.5 py-0.5 text-xs dark:border-ink-700">{k}</kbd></dt>, <dd key={v}>{v}</dd>])}
      </dl>
    </Modal>
  );
}
