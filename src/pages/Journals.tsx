import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { db } from '../db/db';
import type { JournalSource } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney } from '../lib/money';
import { findReversal, reverseJournal } from '../ledger/engine';
import { postManualJournal, type ManualLine } from '../services/accounting';
import { useAction, useApp } from '../state/app';
import { useAccounts, useContacts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountSelect, ContactSelect, DataTable, Empty, ErrorBox, Loading, Modal, MoneyInput, PageHeader, ReadOnlyNotice, Tabs, TaxSelect, TextField } from '../ui/kit';
import NotFound from './NotFound';

const SOURCE_LABEL: Record<JournalSource, string> = {
  MANUAL: 'Manual journal', INVOICE: 'Invoice', BILL: 'Bill', SCN: 'Credit note', PCN: 'Supplier credit', PAYMENT: 'Payment', ALLOCATION: 'Credit allocation',
  BANK: 'Bank transaction', TRANSFER: 'Transfer', EXPENSE: 'Expense', OPENING: 'Opening balances', DEPRECIATION: 'Depreciation', ASSET: 'Asset disposal',
  PAYROLL: 'Payroll', VAT: 'VAT payment', YEAR_END: 'Year-end close', REVERSAL: 'Reversal', INVENTORY: 'Stock adjustment',
};

export default function Journals() {
  const [tab, setTab] = useState<'manual' | 'all'>('manual');
  const journals = useLiveQuery(async () => {
    const js = tab === 'manual' ? await db.journals.where('source').anyOf('MANUAL', 'REVERSAL', 'OPENING', 'YEAR_END').toArray() : await db.journals.toArray();
    const revs = new Set((await db.journals.where('reversesId').above('').toArray()).map((j) => j.reversesId));
    const totals = new Map<string, number>();
    const lines = await db.lines.where('journalId').anyOf(js.map((j) => j.id)).toArray();
    for (const l of lines) totals.set(l.journalId, (totals.get(l.journalId) ?? 0) + l.debit);
    return js.map((j) => ({ j, total: totals.get(j.id) ?? 0, reversed: revs.has(j.id) }));
  }, [tab]);
  const nav = useNavigate();
  const { can } = useApp();
  return (
    <div>
      <PageHeader title="Journals" subtitle="Posted journals are permanent. Corrections are made by reversal."
        actions={can('journals') && <Link to="/journals/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />New manual journal</Link>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'manual', label: 'Manual & adjustments' }, { value: 'all', label: 'All journals' }]} />
      <div className="card">
        <DataTable rows={journals} rowKey={(r) => r.j.id} onRowClick={(r) => nav(`/journals/${r.j.id}`)} search={(r) => `${r.j.number} ${r.j.narration}`} initialSort={{ key: 'num', dir: -1 }}
          empty={<Empty icon="journal" title="No journals" body="Manual journals are for accruals, corrections and adjustments." />}
          columns={[
            { key: 'num', header: 'No.', sort: (r) => r.j.number, render: (r) => <span className="font-mono text-xs">{r.j.number}</span> },
            { key: 'date', header: 'Date', sort: (r) => r.j.date, render: (r) => fmtDate(r.j.date) },
            { key: 'n', header: 'Narration', render: (r) => <div className={r.reversed ? 'text-ink-400 line-through' : ''}>{r.j.narration}<div className="text-xs text-ink-500 no-underline">{SOURCE_LABEL[r.j.source]}{r.reversed ? ' · reversed' : ''}</div></div> },
            { key: 'by', header: 'By', hideSm: true, render: (r) => r.j.createdBy },
            { key: 't', header: 'Total', align: 'right', sort: (r) => r.total, render: (r) => fmtMoney(r.total) },
          ]} />
      </div>
    </div>
  );
}

interface Row extends ManualLine { key: number }

export function JournalEdit() {
  const { can } = useApp();
  const nav = useNavigate();
  const { run, busy } = useAction();
  const accounts = useAccounts();
  const [date, setDate] = useState(today());
  const [narration, setNarration] = useState('');
  const [autoRev, setAutoRev] = useState('');
  const [rows, setRows] = useState<Row[]>([{ key: 1, accountId: '', debit: 0, credit: 0 }, { key: 2, accountId: '', debit: 0, credit: 0 }]);
  const [error, setError] = useState('');
  if (!can('journals')) return <div><PageHeader title="New manual journal" /><ReadOnlyNotice /></div>;
  const dr = rows.reduce((a, r) => a + (r.debit || 0), 0);
  const cr = rows.reduce((a, r) => a + (r.credit || 0), 0);
  const up = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const needsContact = (id: string) => accounts?.byId.get(id)?.system === 'AR' || accounts?.byId.get(id)?.system === 'AP';
  return (
    <div>
      <PageHeader title="New manual journal" back={{ to: '/journals', label: 'Journals' }} subtitle="Debits must equal credits. VAT on a line is calculated on the net amount and posted to VAT control." />
      {error && <div className="mb-4"><ErrorBox error={error} /></div>}
      <div className="card p-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField label="Narration" required value={narration} onChange={setNarration} className="sm:col-span-2" placeholder="e.g. Accrue December electricity" />
          <TextField label="Date" type="date" value={date} onChange={setDate} />
          <TextField label="Auto-reverse on (optional)" type="date" value={autoRev} onChange={setAutoRev} hint="For accruals and prepayments." />
        </div>
        <div className="mt-5 overflow-x-auto">
          <table className="tbl min-w-[860px]">
            <thead><tr><th>Account</th><th>Description</th><th className="w-44">VAT</th><th className="w-44">Contact</th><th className="w-32 text-right">Debit</th><th className="w-32 text-right">Credit</th><th className="w-10" /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key}>
                  <td><AccountSelect className="input py-1.5" ariaLabel={`Line ${i + 1} account`} value={r.accountId} onChange={(v) => up(i, { accountId: v })} /></td>
                  <td><input className="input py-1.5" aria-label={`Line ${i + 1} description`} value={r.description ?? ''} onChange={(e) => up(i, { description: e.target.value })} /></td>
                  <td><TaxSelect className="input py-1.5" ariaLabel={`Line ${i + 1} VAT`} kind="ANY" date={date} value={r.taxCode ?? 'NOVAT'} onChange={(v) => up(i, { taxCode: v })} /></td>
                  <td>{needsContact(r.accountId) ? <ContactSelect className="input py-1.5" ariaLabel={`Line ${i + 1} contact`} value={r.contactId} onChange={(v) => up(i, { contactId: v })} /> : <span className="text-xs text-ink-400">-</span>}</td>
                  <td><MoneyInput className="input py-1.5" ariaLabel={`Line ${i + 1} debit`} value={r.debit || null} onChange={(p) => up(i, { debit: p ?? 0, credit: p ? 0 : r.credit })} /></td>
                  <td><MoneyInput className="input py-1.5" ariaLabel={`Line ${i + 1} credit`} value={r.credit || null} onChange={(p) => up(i, { credit: p ?? 0, debit: p ? 0 : r.debit })} /></td>
                  <td><button className="btn-ghost p-1.5" aria-label={`Remove line ${i + 1}`} disabled={rows.length <= 2} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Icon name="trash" className="h-4 w-4" /></button></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="font-semibold"><td colSpan={4}><button className="btn-ghost" onClick={() => setRows((rs) => [...rs, { key: Date.now(), accountId: '', debit: 0, credit: 0 }])}><Icon name="plus" className="h-4 w-4" />Add line</button></td><td className="num">{fmtMoney(dr)}</td><td className="num">{fmtMoney(cr)}</td><td /></tr></tfoot>
          </table>
        </div>
        <div className={`mt-3 text-right text-sm font-semibold ${dr === cr && dr > 0 ? 'text-brand-700' : 'text-coral-600'}`}>{dr === cr ? (dr > 0 ? 'Balanced' : 'Enter amounts') : `Out of balance by ${fmtMoney(Math.abs(dr - cr))}`}</div>
        <div className="mt-4 flex justify-end gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
          <button className="btn-ghost" onClick={() => nav('/journals')}>Cancel</button>
          <button className="btn-primary" disabled={busy || dr !== cr || dr === 0} onClick={() => run(async () => {
            setError('');
            try {
              const j = await postManualJournal({ date, narration, autoReverseDate: autoRev || undefined, lines: rows.filter((r) => r.accountId) });
              nav(`/journals/${j.id}`);
            } catch (e) { setError((e as Error).message); throw e; }
          }, 'Journal posted')}>Post journal</button>
        </div>
      </div>
    </div>
  );
}

export function JournalView() {
  const { id } = useParams();
  const j = useLiveQuery(() => db.journals.get(id!), [id]);
  const lines = useLiveQuery(() => db.lines.where('journalId').equals(id!).toArray(), [id]);
  const reversal = useLiveQuery(() => findReversal(id!), [id]);
  const original = useLiveQuery(() => (j?.reversesId ? db.journals.get(j.reversesId) : undefined), [j?.reversesId]);
  const sourceDoc = useLiveQuery(async () => {
    if (!j?.sourceId) return undefined;
    const d = await db.docs.get(j.sourceId);
    if (d) return { to: `/docs/${d.kind}/${d.id}`, label: d.number };
    const p = await db.payments.get(j.sourceId);
    if (p?.allocations[0]) { const pd = await db.docs.get(p.allocations[0].docId); if (pd) return { to: `/docs/${pd.kind}/${pd.id}`, label: `${pd.number} (payment)` }; }
    return undefined;
  }, [j?.sourceId]);
  const accounts = useAccounts();
  const contacts = useContacts();
  const { can } = useApp();
  const [rev, setRev] = useState(false);
  if (j === undefined) return <Loading />;
  if (!j) return <NotFound />;
  const dr = (lines ?? []).reduce((a, l) => a + l.debit, 0);
  const cr = (lines ?? []).reduce((a, l) => a + l.credit, 0);
  return (
    <div>
      <PageHeader title={`Journal ${j.number}`} back={{ to: '/journals', label: 'Journals' }} subtitle={<>{SOURCE_LABEL[j.source]} · {fmtDate(j.date)} · posted by {j.createdBy} on {fmtDate(j.createdAt.slice(0, 10))}</>}
        actions={can('journals') && !reversal && !j.reversesId && j.source === 'MANUAL' && <button className="btn-secondary" onClick={() => setRev(true)}><Icon name="undo" className="h-4 w-4" />Reverse</button>} />
      <div className="mb-4 space-y-2">
        {reversal && <div className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-100">Reversed by <Link className="link" to={`/journals/${reversal.id}`}>{reversal.number}</Link> on {fmtDate(reversal.date)}.</div>}
        {original && <div className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-100">This journal reverses <Link className="link" to={`/journals/${original.id}`}>{original.number}</Link>.</div>}
        {sourceDoc && <div className="text-sm">Source: <Link className="link" to={sourceDoc.to}>{sourceDoc.label}</Link></div>}
      </div>
      <div className="card">
        <p className="border-b border-ink-100 px-4 py-3 font-medium dark:border-ink-800">{j.narration}</p>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Account</th><th>Description</th><th className="hidden md:table-cell">VAT</th><th className="hidden md:table-cell">Contact</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
            <tbody>{(lines ?? []).map((l) => <tr key={l.id}><td><Link className="link" to={`/reports/general-ledger?account=${l.accountId}`}>{accounts?.byId.get(l.accountId)?.code} {accounts?.byId.get(l.accountId)?.name}</Link></td><td>{l.description}{l.currency && <span className="text-xs text-ink-500"> ({l.currency} {((l.fxAmount ?? 0) / 100).toFixed(2)})</span>}</td><td className="hidden md:table-cell">{l.taxCode}{l.vatLine ? ' (VAT)' : ''}</td><td className="hidden md:table-cell">{l.contactId ? contacts?.byId.get(l.contactId)?.name : ''}</td><td className="num">{l.debit ? fmtMoney(l.debit) : ''}</td><td className="num">{l.credit ? fmtMoney(l.credit) : ''}</td></tr>)}</tbody>
            <tfoot><tr className="font-semibold"><td colSpan={4}>Total</td><td className="num">{fmtMoney(dr)}</td><td className="num">{fmtMoney(cr)}</td></tr></tfoot>
          </table>
        </div>
      </div>
      {rev && <ReverseModal id={j.id} date={j.date} onClose={() => setRev(false)} />}
    </div>
  );
}

function ReverseModal({ id, date, onClose }: { id: string; date: string; onClose: () => void }) {
  const [d, setD] = useState(date);
  const [reason, setReason] = useState('Posted in error');
  const { run, busy } = useAction();
  const nav = useNavigate();
  return (
    <Modal title="Reverse journal" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { const r = await reverseJournal(id, d, reason); onClose(); nav(`/journals/${r.id}`); }, 'Reversal posted')}>Post reversal</button></>}>
      <p className="mb-3 text-sm text-ink-500">An equal and opposite journal is posted. The original stays unchanged.</p>
      <div className="grid gap-4 sm:grid-cols-2"><TextField label="Reversal date" type="date" value={d} onChange={setD} /><TextField label="Reason" value={reason} onChange={setReason} /></div>
    </Modal>
  );
}

