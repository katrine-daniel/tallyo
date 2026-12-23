import { useLiveQuery } from 'dexie-react-hooks';
import { Fragment, useMemo, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Account, CompanySettings, Contact, Doc, Journal, JournalLine } from '../db/types';
import { addDays, addMonths, diffDays, endOfMonth, financialYear, fmtDate, fmtMonth, monthRange, startOfMonth, today } from '../lib/dates';
import { fmtPlain, type Pence } from '../lib/money';
import { tablePdf } from '../lib/pdf';
import { AGE_BUCKETS, aged, balanceSheet, cashFlow, generalLedger, monthlyByAccount, profitAndLoss, trialBalance } from '../ledger/reports';
import { toCsv } from '../services/bank';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { AccountSelect, Card, Empty, Loading, PageHeader, downloadText } from '../ui/kit';
import NotFound from './NotFound';

interface ReportDef { slug: string; title: string; blurb: string; icon: string; mode: 'range' | 'asAt'; pro?: boolean; group: string }
export const REPORTS: ReportDef[] = [
  { slug: 'profit-and-loss', title: 'Profit and loss', blurb: 'Income less expenses for a period, with comparisons.', icon: 'chart', mode: 'range', group: 'Financial statements' },
  { slug: 'balance-sheet', title: 'Balance sheet', blurb: 'What the business owns and owes on a date.', icon: 'layers', mode: 'asAt', group: 'Financial statements' },
  { slug: 'cash-flow', title: 'Cash flow statement', blurb: 'Cash in and out by operating, investing and financing.', icon: 'swap', mode: 'range', group: 'Financial statements' },
  { slug: 'aged-receivables', title: 'Aged receivables', blurb: 'Who owes you money and for how long.', icon: 'invoice', mode: 'asAt', group: 'Customers and suppliers' },
  { slug: 'aged-payables', title: 'Aged payables', blurb: 'What you owe suppliers and when it falls due.', icon: 'bill', mode: 'asAt', group: 'Customers and suppliers' },
  { slug: 'trial-balance', title: 'Trial balance', blurb: 'Every account balance; debits equal credits.', icon: 'list', mode: 'asAt', pro: true, group: 'Accountant' },
  { slug: 'general-ledger', title: 'General ledger', blurb: 'Every journal line by account with running balance.', icon: 'journal', mode: 'range', pro: true, group: 'Accountant' },
  { slug: 'budget-vs-actual', title: 'Budget vs actual', blurb: 'Compare results with your budget month by month.', icon: 'target', mode: 'range', pro: true, group: 'Accountant' },
];

export default function Reports() {
  const { mode } = useApp();
  const groups = [...new Set(REPORTS.map((r) => r.group))];
  return (
    <div>
      <PageHeader title="Reports" subtitle="Every figure is calculated from posted journal lines. Click any amount to drill down." />
      <div className="space-y-6">
        {groups.map((g) => {
          const list = REPORTS.filter((r) => r.group === g && (mode === 'PRO' || !r.pro));
          if (!list.length) return null;
          return (
            <section key={g}>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-ink-500">{g}</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((r) => (
                  <Link key={r.slug} to={`/reports/${r.slug}`} className="card flex gap-3 p-4 transition hover:border-brand-400">
                    <div className="h-fit rounded-xl bg-brand-50 p-2 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Icon name={r.icon} /></div>
                    <div><div className="font-semibold">{r.title}</div><div className="text-sm text-ink-500">{r.blurb}</div></div>
                  </Link>
                ))}
              </div>
            </section>
          );
        })}
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-ink-500">Tax</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Link to="/vat" className="card flex gap-3 p-4 transition hover:border-brand-400">
              <div className="h-fit rounded-xl bg-brand-50 p-2 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Icon name="percent" /></div>
              <div><div className="font-semibold">VAT returns</div><div className="text-sm text-ink-500">Boxes 1 to 9 with the transactions behind each figure.</div></div>
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}

/* ---------------- report model ---------------- */

type Val = Pence | string | null;
interface RRow { label: ReactNode; text: string; values: Val[]; links?: (string | undefined)[]; to?: string; kind?: 'head' | 'row' | 'total' | 'grand' | 'sub'; indent?: boolean }
interface Model { columns: string[]; first: string; rows: RRow[]; checks?: { ok: boolean; label: string }[]; note?: ReactNode }

interface Data { s: CompanySettings; accounts: Account[]; lines: JournalLine[]; journals: Map<string, Journal>; docs: Map<string, Doc>; contacts: Map<string, Contact> }

const glLink = (accountId: string, from: string, to: string) => `/reports/general-ledger?account=${accountId}&from=${from}&to=${to}`;

function shiftRange(from: string, to: string, how: 'period' | 'year', n: number) {
  if (how === 'year') return { from: addMonths(from, -12 * n), to: addMonths(to, -12 * n) };
  // whole months shift by the month count, otherwise by days
  if (from === startOfMonth(from) && to === endOfMonth(to)) {
    const months = monthRange(from, to).length;
    const f = addMonths(from, -months * n);
    return { from: f, to: endOfMonth(addMonths(f, months - 1)) };
  }
  const days = diffDays(to, from) + 1;
  return { from: addDays(from, -days * n), to: addDays(to, -days * n) };
}

function rangeLabel(from: string, to: string) {
  if (from === startOfMonth(from) && to === endOfMonth(to) && from.slice(0, 7) === to.slice(0, 7)) return fmtMonth(from);
  return `${fmtDate(from)} – ${fmtDate(to)}`;
}

function plModel(d: Data, from: string, to: string, compare: 'none' | 'period' | 'year', count: number): Model {
  const periods = [{ from, to }];
  if (compare !== 'none') for (let i = 1; i <= count; i++) periods.push(shiftRange(from, to, compare, i));
  const reports = periods.map((p) => profitAndLoss(d.accounts, d.lines, p.from, p.to));
  const rows: RRow[] = [];
  const sectionRows = (key: 'income' | 'cos' | 'otherIncome' | 'overheads') => {
    const title = reports[0][key].title;
    const accIds = new Map<string, Account>();
    for (const r of reports) for (const row of r[key].rows) accIds.set(row.account.id, row.account);
    if (!accIds.size) return;
    rows.push({ label: title, text: title, values: periods.map(() => null), kind: 'head' });
    for (const a of [...accIds.values()].sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }))) {
      rows.push({
        label: a.name, text: `${a.code} ${a.name}`, indent: true,
        values: reports.map((r) => r[key].rows.find((x) => x.account.id === a.id)?.amount ?? 0),
        links: periods.map((p) => glLink(a.id, p.from, p.to)),
      });
    }
    rows.push({ label: `Total ${title.toLowerCase()}`, text: `Total ${title.toLowerCase()}`, values: reports.map((r) => r[key].total), kind: 'total' });
  };
  sectionRows('income');
  sectionRows('cos');
  rows.push({ label: 'Gross profit', text: 'Gross profit', values: reports.map((r) => r.grossProfit), kind: 'sub' });
  sectionRows('otherIncome');
  sectionRows('overheads');
  rows.push({ label: 'Net profit', text: 'Net profit', values: reports.map((r) => r.netProfit), kind: 'grand' });
  return { first: 'Account', columns: periods.map((p) => rangeLabel(p.from, p.to)), rows };
}

function bsModel(d: Data, asAt: string, compare: 'none' | 'period' | 'year', count: number): Model {
  const dates = [asAt];
  if (compare !== 'none') for (let i = 1; i <= count; i++) dates.push(compare === 'year' ? addMonths(asAt, -12 * i) : endOfMonth(addMonths(asAt, -i)));
  const reps = dates.map((dt) => balanceSheet(d.accounts, d.lines, dt, financialYear(dt, d.s.fyEndMonth, d.s.fyEndDay).start));
  const rows: RRow[] = [];
  const fyStart = (dt: string) => financialYear(dt, d.s.fyEndMonth, d.s.fyEndDay).start;
  const addSection = (key: 'bank' | 'current' | 'fixed' | 'noncurrentAssets' | 'currentLiab' | 'longLiab') => {
    const accs = new Map<string, Account>();
    for (const r of reps) for (const row of r[key].rows) accs.set(row.account.id, row.account);
    if (!accs.size) return;
    const title = reps[0][key].title;
    rows.push({ label: title, text: title, values: dates.map(() => null), kind: 'head' });
    for (const a of [...accs.values()].sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }))) {
      rows.push({ label: a.name, text: `${a.code} ${a.name}`, indent: true, values: reps.map((r) => r[key].rows.find((x) => x.account.id === a.id)?.amount ?? 0), links: dates.map((dt) => glLink(a.id, fyStart(dt), dt)) });
    }
    rows.push({ label: `Total ${title.toLowerCase()}`, text: `Total ${title.toLowerCase()}`, values: reps.map((r) => r[key].total), kind: 'total' });
  };
  rows.push({ label: 'Assets', text: 'Assets', values: dates.map(() => null), kind: 'head' });
  addSection('bank'); addSection('current'); addSection('fixed'); addSection('noncurrentAssets');
  rows.push({ label: 'Total assets', text: 'Total assets', values: reps.map((r) => r.totalAssets), kind: 'sub' });
  rows.push({ label: 'Liabilities', text: 'Liabilities', values: dates.map(() => null), kind: 'head' });
  addSection('currentLiab'); addSection('longLiab');
  rows.push({ label: 'Total liabilities', text: 'Total liabilities', values: reps.map((r) => r.totalLiabilities), kind: 'sub' });
  rows.push({ label: 'Net assets', text: 'Net assets', values: reps.map((r) => r.netAssets), kind: 'grand' });
  rows.push({ label: 'Equity', text: 'Equity', values: dates.map(() => null), kind: 'head' });
  const labels = [...new Set(reps.flatMap((r) => r.equityRows.map((e) => e.label)))];
  for (const l of labels) {
    rows.push({
      label: l, text: l, indent: true,
      values: reps.map((r) => r.equityRows.find((e) => e.label === l)?.amount ?? 0),
      links: reps.map((r, i) => { const e = r.equityRows.find((x) => x.label === l); return e?.accountId ? glLink(e.accountId, fyStart(dates[i]), dates[i]) : l === 'Current year earnings' ? `/reports/profit-and-loss?from=${fyStart(dates[i])}&to=${dates[i]}` : undefined; }),
    });
  }
  rows.push({ label: 'Total equity', text: 'Total equity', values: reps.map((r) => r.totalEquity), kind: 'grand' });
  return {
    first: 'Account', columns: dates.map((dt) => fmtDate(dt)), rows,
    checks: reps.map((r, i) => ({ ok: r.balanced, label: `${fmtDate(dates[i])}: assets ${fmtPlain(r.totalAssets)} = liabilities ${fmtPlain(r.totalLiabilities)} + equity ${fmtPlain(r.totalEquity)}` })),
  };
}

function tbModel(d: Data, asAt: string): Model {
  const tb = trialBalance(d.accounts, d.lines, asAt);
  const fy = financialYear(asAt, d.s.fyEndMonth, d.s.fyEndDay);
  return {
    first: 'Account', columns: ['Debit', 'Credit'],
    rows: [
      ...tb.rows.map((r): RRow => ({ label: `${r.account.code} · ${r.account.name}`, text: `${r.account.code} ${r.account.name}`, values: [r.debit || null, r.credit || null], links: [glLink(r.account.id, fy.start, asAt), glLink(r.account.id, fy.start, asAt)] })),
      { label: 'Total', text: 'Total', values: [tb.totalDebit, tb.totalCredit], kind: 'grand' },
    ],
    checks: [{ ok: tb.balanced, label: `Debits ${fmtPlain(tb.totalDebit)} ${tb.balanced ? '=' : '≠'} credits ${fmtPlain(tb.totalCredit)}` }],
  };
}

function glModel(d: Data, from: string, to: string, accountId?: string): Model {
  const gl = generalLedger(d.accounts, d.lines, d.journals, from, to, accountId);
  if (!accountId) {
    return {
      first: 'Account', columns: ['Opening', 'Debits', 'Credits', 'Closing'],
      rows: gl.map((g) => ({ label: `${g.account.code} · ${g.account.name}`, text: `${g.account.code} ${g.account.name}`, values: [g.opening, g.debit, g.credit, g.closing], to: glLink(g.account.id, from, to) })),
      note: 'Choose an account, or click a row, to see each transaction. Income and expense accounts open at zero for the period.',
    };
  }
  const rows: RRow[] = [];
  for (const g of gl) {
    rows.push({ label: `${g.account.code} · ${g.account.name}`, text: `${g.account.code} ${g.account.name}`, values: ['', '', null, null, null], kind: 'head' });
    rows.push({ label: 'Opening balance', text: 'Opening balance', values: ['', '', null, null, g.opening], indent: true });
    for (const e of g.entries) {
      rows.push({
        label: fmtDate(e.line.date), text: e.line.date, indent: true,
        values: [e.journal?.number ?? '', e.line.description || e.journal?.narration || '', e.line.debit || null, e.line.credit || null, e.balance],
        to: `/journals/${e.line.journalId}`,
      });
    }
    rows.push({ label: 'Closing balance', text: 'Closing balance', values: ['', '', g.debit, g.credit, g.closing], kind: 'total' });
  }
  return { first: 'Date', columns: ['Journal', 'Description', 'Debit', 'Credit', 'Balance'], rows };
}

function cfModel(d: Data, from: string, to: string): Model {
  const cf = cashFlow(d.accounts, d.lines, from, to);
  const rows: RRow[] = [{ label: 'Opening cash', text: 'Opening cash', values: [cf.opening], kind: 'sub' }];
  const add = (title: string, list: { label: string; amount: Pence }[], total: Pence) => {
    rows.push({ label: title, text: title, values: [null], kind: 'head' });
    for (const r of list) rows.push({ label: r.label, text: r.label, values: [r.amount], indent: true });
    rows.push({ label: `Net cash from ${title.toLowerCase().replace(' activities', '')} activities`, text: `Net ${title}`, values: [total], kind: 'total' });
  };
  add('Operating activities', cf.operating, cf.totals.operating);
  add('Investing activities', cf.investing, cf.totals.investing);
  add('Financing activities', cf.financing, cf.totals.financing);
  rows.push({ label: 'Net change in cash', text: 'Net change in cash', values: [cf.net], kind: 'sub' });
  rows.push({ label: 'Closing cash', text: 'Closing cash', values: [cf.closing], kind: 'grand' });
  return { first: '', columns: [rangeLabel(from, to)], rows, checks: [{ ok: cf.reconciles, label: `Opening ${fmtPlain(cf.opening)} + movement ${fmtPlain(cf.net)} = closing ${fmtPlain(cf.closing)} (bank accounts)` }] };
}

function agedModel(d: Data, kind: 'AR' | 'AP', asAt: string, detail: boolean): Model {
  const control = d.accounts.find((a) => a.system === kind)!;
  const r = aged(kind, control.id, d.lines, d.docs, asAt);
  const rows: RRow[] = [];
  for (const c of r.contacts) {
    const name = d.contacts.get(c.contactId)?.name ?? 'Unknown contact';
    rows.push({ label: name, text: name, values: [...c.buckets, c.total], to: `/contacts/${c.contactId}`, kind: detail ? 'head' : 'row' });
    if (detail) for (const doc of c.docs.sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
      const dd = d.docs.get(doc.docId);
      rows.push({ label: `${doc.number} · due ${fmtDate(doc.dueDate)}`, text: `${doc.number} due ${doc.dueDate}`, indent: true, values: AGE_BUCKETS.map((_, i) => (i === doc.bucket ? doc.outstanding : null)).concat([doc.outstanding]), to: dd ? `/docs/${dd.kind}/${dd.id}` : undefined });
    }
  }
  rows.push({ label: 'Total', text: 'Total', values: [...r.totals, r.total], kind: 'grand' });
  return {
    first: kind === 'AR' ? 'Customer' : 'Supplier', columns: [...AGE_BUCKETS, 'Total'], rows,
    checks: [{ ok: r.matchesControl, label: `Aged total ${fmtPlain(r.total)} ${r.matchesControl ? 'matches' : 'does not match'} ${control.name} control account ${fmtPlain(r.control)}` }],
  };
}

function budgetModel(d: Data, budget: { start: string; lines: { accountId: string; months: Pence[] }[] } | undefined, from: string, to: string): Model {
  if (!budget) return { first: 'Account', columns: [], rows: [], note: 'Create a budget first.' };
  const months = monthRange(budget.start, endOfMonth(addMonths(budget.start, 11)));
  const inRange = months.map((m) => m >= startOfMonth(from) && m <= to);
  const actual = monthlyByAccount(d.lines, d.accounts, months);
  const accById = new Map(d.accounts.map((a) => [a.id, a]));
  const ids = new Set([...budget.lines.map((l) => l.accountId), ...actual.keys()]);
  const rows: RRow[] = [];
  let tb = 0, ta = 0;
  const sign = (a: Account) => (a.type === 'REVENUE' ? 1 : -1);
  for (const id of [...ids].sort((x, y) => (accById.get(x)?.code ?? '').localeCompare(accById.get(y)?.code ?? '', undefined, { numeric: true }))) {
    const a = accById.get(id);
    if (!a) continue;
    const b = (budget.lines.find((l) => l.accountId === id)?.months ?? []).reduce((s, v, i) => s + (inRange[i] ? v : 0), 0);
    const act = (actual.get(id) ?? []).reduce((s, v, i) => s + (inRange[i] ? v : 0), 0);
    if (!b && !act) continue;
    tb += b * sign(a); ta += act * sign(a);
    const variance = a.type === 'REVENUE' ? act - b : b - act;
    rows.push({ label: `${a.code} · ${a.name}`, text: `${a.code} ${a.name}`, values: [b, act, variance, b ? `${Math.round((variance / Math.abs(b)) * 100)}%` : ''], links: [undefined, glLink(id, from, to)] });
  }
  rows.push({ label: 'Net profit', text: 'Net profit', values: [tb, ta, ta - tb, tb ? `${Math.round(((ta - tb) / Math.abs(tb)) * 100)}%` : ''], kind: 'grand' });
  return { first: 'Account', columns: ['Budget', 'Actual', 'Variance (favourable +)', '%'], rows, note: 'Covers budget months within the selected dates.' };
}

/* ---------------- page ---------------- */

export function ReportPage() {
  const { report } = useParams();
  const def = REPORTS.find((r) => r.slug === report);
  const [sp, setSp] = useSearchParams();
  const { settings } = useApp();
  const { run, busy } = useAction();
  const t = today();
  const fy = settings ? financialYear(t, settings.fyEndMonth, settings.fyEndDay) : { start: startOfMonth(t), end: t };
  const from = sp.get('from') ?? (def?.slug === 'general-ledger' ? startOfMonth(t) : fy.start);
  const to = sp.get('to') ?? (def?.mode === 'asAt' ? t : fy.end < t ? fy.end : t);
  const asAt = sp.get('asAt') ?? (sp.get('to') ?? t);
  const compare = (sp.get('compare') as 'none' | 'period' | 'year') ?? 'none';
  const count = Number(sp.get('count') ?? 1);
  const account = sp.get('account') ?? '';
  const detail = sp.get('detail') === '1';
  const budgetId = sp.get('budget') ?? '';
  const set = (patch: Record<string, string | undefined>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
    setSp(n, { replace: true });
  };

  const data = useLiveQuery(async (): Promise<Data | null> => {
    const s = await db.settings.get('company');
    if (!s) return null;
    const [accounts, lines, journals, docs, contacts] = await Promise.all([db.accounts.toArray(), db.lines.toArray(), db.journals.toArray(), db.docs.toArray(), db.contacts.toArray()]);
    return { s, accounts, lines, journals: new Map(journals.map((j) => [j.id, j])), docs: new Map(docs.map((d) => [d.id, d])), contacts: new Map(contacts.map((c) => [c.id, c])) };
  }, []);
  const budgets = useLiveQuery(() => db.budgets.toArray(), []);
  const budget = budgets?.find((b) => b.id === budgetId) ?? budgets?.[0];

  const model = useMemo((): Model | null => {
    if (!data || !def) return null;
    switch (def.slug) {
      case 'profit-and-loss': return plModel(data, from, to, compare, count);
      case 'balance-sheet': return bsModel(data, asAt, compare, count);
      case 'trial-balance': return tbModel(data, asAt);
      case 'general-ledger': return glModel(data, from, to, account || undefined);
      case 'cash-flow': return cfModel(data, from, to);
      case 'aged-receivables': return agedModel(data, 'AR', asAt, detail);
      case 'aged-payables': return agedModel(data, 'AP', asAt, detail);
      case 'budget-vs-actual': return budgetModel(data, budget, from, to);
      default: return null;
    }
  }, [data, def, from, to, asAt, compare, count, account, detail, budget]);

  if (!def) return <NotFound />;
  const subtitle = def.mode === 'asAt' ? `As at ${fmtDate(asAt)}` : `${fmtDate(from)} to ${fmtDate(to)}`;
  const cell = (v: Val) => (v === null ? '' : typeof v === 'string' ? v : fmtPlain(v));
  const exportRows = () => (model?.rows ?? []).map((r) => [r.indent ? `  ${r.text}` : r.text, ...r.values.map(cell)]);
  const fileBase = `${def.slug}-${def.mode === 'asAt' ? asAt : `${from}_${to}`}`;
  const presets = [
    { label: 'This month', from: startOfMonth(t), to: endOfMonth(t) },
    { label: 'Last month', from: startOfMonth(addMonths(t, -1)), to: endOfMonth(addMonths(t, -1)) },
    { label: 'This quarter', from: startOfMonth(addMonths(t, -((Number(t.slice(5, 7)) - 1) % 3))), to: endOfMonth(addMonths(t, 2 - ((Number(t.slice(5, 7)) - 1) % 3))) },
    { label: 'This financial year', from: fy.start, to: fy.end },
    { label: 'Last financial year', from: addMonths(fy.start, -12), to: addDays(fy.start, -1) },
  ];

  return (
    <div>
      <PageHeader title={def.title} back={{ to: '/reports', label: 'Reports' }} subtitle={<>{settings?.name} · {subtitle} · GBP</>}
        actions={model && model.rows.length > 0 && <>
          <button className="btn-secondary" onClick={() => downloadText(`${fileBase}.csv`, toCsv([model.first || def.title, ...model.columns], exportRows()))}><Icon name="download" className="h-4 w-4" />CSV</button>
          <button className="btn-secondary" disabled={busy} onClick={() => run(() => tablePdf(def.title, `${settings?.name ?? ''} · ${subtitle} · GBP`, [model.first || '', ...model.columns], exportRows(), `${fileBase}.pdf`), 'PDF downloaded')}><Icon name="download" className="h-4 w-4" />PDF</button>
        </>} />

      <div className="card mb-4 flex flex-wrap items-end gap-3 p-4 no-print">
        {def.mode === 'range' ? (
          <>
            <div><label className="label" htmlFor="r-from">From</label><input id="r-from" type="date" className="input" value={from} onChange={(e) => e.target.value && set({ from: e.target.value })} /></div>
            <div><label className="label" htmlFor="r-to">To</label><input id="r-to" type="date" className="input" value={to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></div>
            <div>
              <label className="label" htmlFor="r-preset">Quick range</label>
              <select id="r-preset" className="input" value="" onChange={(e) => { const p = presets[Number(e.target.value)]; if (p) set({ from: p.from, to: p.to }); }}>
                <option value="">Choose…</option>
                {presets.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
              </select>
            </div>
          </>
        ) : (
          <div><label className="label" htmlFor="r-asat">As at</label><input id="r-asat" type="date" className="input" value={asAt} onChange={(e) => e.target.value && set({ asAt: e.target.value })} /></div>
        )}
        {(def.slug === 'profit-and-loss' || def.slug === 'balance-sheet') && (
          <>
            <div>
              <label className="label" htmlFor="r-cmp">Compare with</label>
              <select id="r-cmp" className="input" value={compare} onChange={(e) => set({ compare: e.target.value === 'none' ? undefined : e.target.value })}>
                <option value="none">No comparison</option>
                <option value="period">{def.slug === 'balance-sheet' ? 'Previous month ends' : 'Previous periods'}</option>
                <option value="year">Same period last year</option>
              </select>
            </div>
            {compare !== 'none' && (
              <div>
                <label className="label" htmlFor="r-count">Number of periods</label>
                <select id="r-count" className="input" value={count} onChange={(e) => set({ count: e.target.value })}>{[1, 2, 3, 4, 5, 6, 11].map((n) => <option key={n} value={n}>{n}</option>)}</select>
              </div>
            )}
          </>
        )}
        {def.slug === 'general-ledger' && (
          <div className="min-w-[240px]"><label className="label" htmlFor="r-acc">Account</label><AccountSelect id="r-acc" value={account} onChange={(v) => set({ account: v || undefined })} /></div>
        )}
        {(def.slug === 'aged-receivables' || def.slug === 'aged-payables') && (
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={detail} onChange={(e) => set({ detail: e.target.checked ? '1' : undefined })} />Show each document</label>
        )}
        {def.slug === 'budget-vs-actual' && (
          <div><label className="label" htmlFor="r-bud">Budget</label>
            <select id="r-bud" className="input" value={budget?.id ?? ''} onChange={(e) => set({ budget: e.target.value })}>
              {(budgets ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}
      </div>

      {!model ? <Loading label="Calculating" /> : (
        <>
          {model.checks?.map((c) => (
            <div key={c.label} className={`mb-2 flex items-center gap-2 rounded-xl px-4 py-2 text-sm ${c.ok ? 'bg-brand-50 text-brand-800 dark:bg-brand-900/30 dark:text-brand-200' : 'bg-coral-400/15 text-coral-600'}`} data-testid="report-check" data-ok={c.ok ? '1' : '0'}>
              <Icon name={c.ok ? 'check' : 'alert'} className="h-4 w-4" />{c.label}
            </div>
          ))}
          <Card padded={false}>
            {model.rows.length === 0 ? <Empty icon="chart" title="Nothing to report" body={model.note ?? 'There are no transactions for these dates.'} /> : (
              <div className="table-wrap">
                <table className="tbl" data-testid="report-table">
                  <thead><tr><th>{model.first}</th>{model.columns.map((c, i) => <th key={i} className={['Journal', 'Description'].includes(c) ? '' : 'text-right'}>{c}</th>)}</tr></thead>
                  <tbody>
                    {model.rows.map((r, i) => (
                      <Fragment key={i}>
                        <tr className={r.kind === 'head' ? 'bg-ink-50 dark:bg-ink-900' : r.kind === 'grand' ? 'border-t-2 border-ink-300 font-bold dark:border-ink-600' : r.kind === 'total' || r.kind === 'sub' ? 'font-semibold' : ''}>
                          <td className={r.indent ? 'pl-8' : r.kind === 'head' ? 'font-semibold' : ''}>{r.to ? <Link className="link" to={r.to}>{r.label}</Link> : r.label}</td>
                          {r.values.map((v, j) => {
                            const text = cell(v);
                            const link = r.links?.[j];
                            const isNum = typeof v === 'number';
                            return <td key={j} className={isNum || v === null ? `num ${isNum && v < 0 ? 'text-coral-600' : ''}` : 'max-w-xs truncate'}>{link && text ? <Link className="hover:underline" to={link}>{text}</Link> : text}</td>;
                          })}
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {model.note && model.rows.length > 0 && <p className="mt-3 text-sm text-ink-500">{model.note}</p>}
        </>
      )}
    </div>
  );
}
