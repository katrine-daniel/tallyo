import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import type { Account, AccountType, DocStatus, VatKind } from '../db/types';
import { fmtMoney, parseMoney, toInput, type Pence } from '../lib/money';
import { codesFor } from '../ledger/vat';
import { SUBTYPE_LABEL } from '../ledger/coa';
import { Icon } from './Icon';

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string } }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {back && <Link to={back.to} className="mb-1 inline-block text-sm text-ink-500 hover:text-brand-700 dark:text-ink-400">← {back.label}</Link>}
        <h1 className="truncate text-2xl font-bold text-ink-900 dark:text-white">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-ink-500 dark:text-ink-400">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 no-print">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = '', padded = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 border-b border-ink-100 px-4 py-3 dark:border-ink-800">
          <h2 className="text-sm font-semibold text-ink-800 dark:text-ink-100">{title}</h2>
          {actions}
        </div>
      )}
      <div className={padded ? 'p-4' : ''}>{children}</div>
    </section>
  );
}

export function Money({ p, currency = 'GBP', className = '', colour = false }: { p: Pence; currency?: string; className?: string; colour?: boolean }) {
  return <span className={`whitespace-nowrap tabular-nums ${colour && p < 0 ? 'text-coral-600' : ''} ${className}`}>{fmtMoney(p, currency)}</span>;
}

const STATUS_STYLE: Record<string, string> = {
  DRAFT: 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200',
  SUBMITTED: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  APPROVED: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
  SENT: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
  PAID: 'bg-brand-100 text-brand-800 dark:bg-brand-900/50 dark:text-brand-200',
  ACCEPTED: 'bg-brand-100 text-brand-800 dark:bg-brand-900/50 dark:text-brand-200',
  INVOICED: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
  BILLED: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
  VOIDED: 'bg-ink-100 text-ink-500 line-through dark:bg-ink-800 dark:text-ink-400',
  DECLINED: 'bg-coral-400/20 text-coral-600',
  OVERDUE: 'bg-coral-400/20 text-coral-600',
  FILED: 'bg-brand-100 text-brand-800 dark:bg-brand-900/50 dark:text-brand-200',
  DEMO: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
};
const STATUS_LABEL: Partial<Record<string, string>> = { APPROVED: 'Awaiting payment', SUBMITTED: 'Awaiting approval' };

export function Badge({ status, label }: { status: DocStatus | string; label?: string }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status] ?? STATUS_STYLE.DRAFT}`}>{label ?? STATUS_LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase()}</span>;
}

export function DemoTag({ what = 'Demo' }: { what?: string }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" title="Simulated: no real connection">{what}</span>;
}

export function Empty({ icon = 'sparkle', title, body, action }: { icon?: string; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 rounded-2xl bg-brand-50 p-3 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Icon name={icon} className="h-7 w-7" /></div>
      <h3 className="font-semibold text-ink-800 dark:text-ink-100">{title}</h3>
      {body && <p className="mt-1 max-w-sm text-sm text-ink-500 dark:text-ink-400">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-12 text-sm text-ink-500" role="status">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-ink-300 border-t-brand-600" />
      {label}…
    </div>
  );
}

export function ErrorBox({ error }: { error: string }) {
  return <div role="alert" className="rounded-xl border border-coral-400/50 bg-coral-400/10 px-4 py-3 text-sm text-coral-600">{error}</div>;
}

export function Field({ label, hint, children, className = '', htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={className}>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-ink-500 dark:text-ink-400">{hint}</p>}
    </div>
  );
}

export function TextField({ label, value, onChange, type = 'text', hint, required, placeholder, className, autoFocus, ...rest }: { label: string; value: string | number | undefined; onChange: (v: string) => void; type?: string; hint?: ReactNode; required?: boolean; placeholder?: string; className?: string; autoFocus?: boolean; min?: string | number; max?: string | number; step?: string; disabled?: boolean; inputMode?: 'decimal' | 'numeric' | 'text' }) {
  const id = useId();
  return (
    <Field label={label + (required ? ' *' : '')} hint={hint} className={className} htmlFor={id}>
      <input id={id} className="input" type={type} value={value ?? ''} required={required} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} {...rest} />
    </Field>
  );
}

/** Money input that keeps the typed text and reports pence (or null when invalid). */
export function MoneyInput({ value, onChange, className = 'input', ariaLabel, placeholder = '0.00', id }: { value: Pence | null | undefined; onChange: (p: Pence | null) => void; className?: string; ariaLabel?: string; placeholder?: string; id?: string }) {
  const [text, setText] = useState(toInput(value ?? null));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) { setText(toInput(value ?? null)); last.current = value; }
  }, [value]);
  return (
    <input
      id={id}
      aria-label={ariaLabel}
      className={`${className} text-right tabular-nums`}
      inputMode="decimal"
      placeholder={placeholder}
      value={text}
      onChange={(e) => { setText(e.target.value); const p = parseMoney(e.target.value); last.current = p ?? undefined; onChange(p); }}
      onBlur={() => { const p = parseMoney(text); if (p !== null) setText(toInput(p)); }}
    />
  );
}

export function MoneyField({ label, value, onChange, hint, className }: { label: string; value: Pence | null | undefined; onChange: (p: Pence | null) => void; hint?: ReactNode; className?: string }) {
  const id = useId();
  return <Field label={label} hint={hint} className={className} htmlFor={id}><MoneyInput id={id} value={value} onChange={onChange} /></Field>;
}

export function SelectField({ label, value, onChange, options, hint, className, required }: { label: string; value: string | undefined; onChange: (v: string) => void; options: { value: string; label: string }[]; hint?: ReactNode; className?: string; required?: boolean }) {
  const id = useId();
  return (
    <Field label={label + (required ? ' *' : '')} hint={hint} className={className} htmlFor={id}>
      <select id={id} className="input" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
}

const TYPE_ORDER: AccountType[] = ['REVENUE', 'EXPENSE', 'ASSET', 'LIABILITY', 'EQUITY'];
const TYPE_LABEL: Record<AccountType, string> = { REVENUE: 'Income', EXPENSE: 'Expenses', ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity' };

export function AccountSelect({ value, onChange, filter, ariaLabel, className = 'input', allowEmpty = true, id }: { value: string | undefined; onChange: (id: string, acc?: Account) => void; filter?: (a: Account) => boolean; ariaLabel?: string; className?: string; allowEmpty?: boolean; id?: string }) {
  const accounts = useLiveQuery(() => db.accounts.toArray(), []);
  const groups = useMemo(() => {
    const list = (accounts ?? []).filter((a) => !a.archived && (!filter || filter(a))).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    return TYPE_ORDER.map((t) => ({ t, items: list.filter((a) => a.type === t) })).filter((g) => g.items.length);
  }, [accounts, filter]);
  return (
    <select id={id} aria-label={ariaLabel} className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value, accounts?.find((a) => a.id === e.target.value))}>
      {allowEmpty && <option value="">Choose account…</option>}
      {groups.map((g) => (
        <optgroup key={g.t} label={TYPE_LABEL[g.t]}>
          {g.items.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function AccountField(props: { label: string; value: string | undefined; onChange: (id: string, acc?: Account) => void; filter?: (a: Account) => boolean; hint?: ReactNode; className?: string }) {
  const id = useId();
  return <Field label={props.label} hint={props.hint} className={props.className} htmlFor={id}><AccountSelect id={id} value={props.value} onChange={props.onChange} filter={props.filter} /></Field>;
}

export function TaxSelect({ value, onChange, kind, date, ariaLabel, className = 'input', id }: { value: string | undefined; onChange: (code: string) => void; kind: VatKind | 'ANY'; date: string; ariaLabel?: string; className?: string; id?: string }) {
  const rates = useLiveQuery(() => db.vatRates.toArray(), []);
  const codes = useMemo(() => codesFor(rates ?? [], kind, date), [rates, kind, date]);
  return (
    <select id={id} aria-label={ariaLabel} className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {codes.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
    </select>
  );
}

export function ContactSelect({ value, onChange, role, ariaLabel, className = 'input', id }: { value: string | undefined; onChange: (id: string) => void; role?: 'customer' | 'supplier'; ariaLabel?: string; className?: string; id?: string }) {
  const contacts = useLiveQuery(() => db.contacts.orderBy('name').toArray(), []);
  const list = (contacts ?? []).filter((c) => !c.archived && (!role || (role === 'customer' ? c.isCustomer : c.isSupplier)));
  return (
    <select id={id} aria-label={ariaLabel} className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose contact…</option>
      {list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.currency !== 'GBP' ? ` (${c.currency})` : ''}</option>)}
    </select>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-ink-950/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={`card flex max-h-[92vh] w-full flex-col rounded-b-none sm:rounded-2xl ${wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'}`}>
        <div className="flex items-center justify-between border-b border-ink-100 px-5 py-3 dark:border-ink-800">
          <h2 className="text-base font-semibold">{title}</h2>
          <button data-close className="btn-ghost -mr-2 p-1.5" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-ink-100 px-5 py-3 dark:border-ink-800">{footer}</div>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { value: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-ink-200 dark:border-ink-800">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold transition ${value === t.value ? 'border-brand-600 text-brand-700 dark:text-brand-300' : 'border-transparent text-ink-500 hover:text-ink-800 dark:hover:text-ink-200'}`}>
          {t.label}{t.count !== undefined && <span className="ml-1.5 rounded-full bg-ink-100 px-1.5 text-xs dark:bg-ink-800">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export interface Column<T> { key: string; header: string; render: (row: T) => ReactNode; sort?: (row: T) => string | number; align?: 'right' | 'left'; className?: string; hideSm?: boolean }

/** Sortable, searchable, paged table with empty state. */
export function DataTable<T>({ rows, columns, rowKey, onRowClick, search, empty, pageSize = 50, initialSort, footer }: {
  rows: T[] | undefined; columns: Column<T>[]; rowKey: (r: T) => string; onRowClick?: (r: T) => void;
  search?: (r: T) => string; empty?: ReactNode; pageSize?: number; initialSort?: { key: string; dir: 1 | -1 }; footer?: ReactNode;
}) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState(initialSort);
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => {
    if (!rows) return undefined;
    let r = rows;
    if (q && search) { const n = q.toLowerCase(); r = r.filter((x) => search(x).toLowerCase().includes(n)); }
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      if (col?.sort) r = [...r].sort((a, b) => { const x = col.sort!(a); const y = col.sort!(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
    }
    return r;
  }, [rows, q, sort, columns, search]);
  useEffect(() => setPage(0), [q, rows?.length]);
  if (!filtered) return <Loading />;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
  return (
    <div>
      {search && (
        <div className="border-b border-ink-100 p-3 dark:border-ink-800">
          <div className="relative max-w-xs">
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-400" />
            <input className="input pl-8" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter rows" />
          </div>
        </div>
      )}
      {filtered.length === 0 ? (empty ?? <Empty title={q ? 'No matches' : 'Nothing here yet'} />) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} className={`${c.align === 'right' ? 'text-right' : ''} ${c.hideSm ? 'hidden md:table-cell' : ''}`} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                    {c.sort ? (
                      <button className="inline-flex items-center gap-1 uppercase hover:text-ink-800 dark:hover:text-ink-200" onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key ? (s.dir === 1 ? -1 : 1) : 1 }))}>
                        {c.header}{sort?.key === c.key && <span aria-hidden>{sort.dir === 1 ? '▲' : '▼'}</span>}
                      </button>
                    ) : c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={rowKey(r)} className={onRowClick ? 'cursor-pointer' : ''} onClick={onRowClick ? () => onRowClick(r) : undefined}
                  tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined}>
                  {columns.map((c) => <td key={c.key} className={`${c.align === 'right' ? 'num' : ''} ${c.hideSm ? 'hidden md:table-cell' : ''} ${c.className ?? ''}`}>{c.render(r)}</td>)}
                </tr>
              ))}
            </tbody>
            {footer}
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-between border-t border-ink-100 px-3 py-2 text-sm dark:border-ink-800">
          <span className="text-ink-500">{filtered.length} rows · page {page + 1} of {pages}</span>
          <div className="flex gap-1">
            <button className="btn-secondary px-2 py-1" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <button className="btn-secondary px-2 py-1" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Stat({ label, value, sub, tone = 'default', to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'default' | 'good' | 'bad'; to?: string }) {
  const body = (
    <div className="card h-full p-4 transition hover:border-brand-300 dark:hover:border-brand-700">
      <div className="text-xs font-semibold uppercase tracking-wide text-ink-500 dark:text-ink-400">{label}</div>
      <div className={`mt-1 whitespace-nowrap text-2xl font-bold tabular-nums ${tone === 'good' ? 'text-brand-700 dark:text-brand-300' : tone === 'bad' ? 'text-coral-600' : 'text-ink-900 dark:text-white'}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-500 dark:text-ink-400">{sub}</div>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

export function accountLabel(a?: Account) { return a ? `${a.code} · ${a.name}` : ''; }
export { SUBTYPE_LABEL };

/** Download text as a file. */
export function downloadText(name: string, text: string, type = 'text/csv') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReadOnlyNotice() {
  return <div className="mb-4 rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100">Your role can view this area but not change it.</div>;
}
