import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { StatementLine } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney, type Pence } from '../lib/money';
import {
  addStatementLine, applyRule, bankSummary, deleteStatementLine, importStatement, parseCsv, postBankTransaction, reconcileMatch, reconcileSplit,
  reconcileTransfer, refreshFeed, suggestionsFor, transfer, undoReconcile, unreconciledBankLines, type CsvMapping, type SplitPart,
} from '../services/bank';
import { computeOutstanding, useContacts } from '../state/hooks';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { AccountSelect, Card, ContactSelect, DataTable, DemoTag, Empty, ErrorBox, Field, Loading, Modal, Money, MoneyInput, PageHeader, ReadOnlyNotice, SelectField, Tabs, TaxSelect, TextField } from '../ui/kit';
import NotFound from './NotFound';

export default function Bank() {
  const data = useLiveQuery(async () => {
    const banks = await db.bankAccounts.toArray();
    return Promise.all(banks.map(async (b) => ({ b, s: await bankSummary(b.id) })));
  }, []);
  const [transferOpen, setTransferOpen] = useState(false);
  const { can } = useApp();
  return (
    <div>
      <PageHeader title="Bank accounts" subtitle="Reconcile statement lines against what is in your books."
        actions={can('bank') && <><button className="btn-secondary" onClick={() => setTransferOpen(true)}><Icon name="swap" className="h-4 w-4" />Transfer money</button><Link to="/bank/rules" className="btn-secondary">Bank rules</Link></>} />
      {!data ? <Loading /> : data.length === 0 ? <Empty icon="bank" title="No bank accounts" body="Add one from Settings → Bank accounts or the setup wizard." action={<Link className="btn-primary" to="/setup">Open setup</Link>} /> : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.map(({ b, s }) => (
            <div key={b.id} className="card overflow-hidden">
              <div className="h-1.5" style={{ background: b.colour ?? '#136f60' }} />
              <div className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <Link to={`/bank/${b.id}`} className="text-lg font-semibold hover:underline">{b.name}</Link>
                    <div className="text-xs text-ink-500">{b.sortCode} {b.accountNumber && `· ****${b.accountNumber.slice(-4)}`} {b.feed === 'DEMO' && <DemoTag what="Demo feed" />}</div>
                  </div>
                  {s.unreconciledCount > 0 && <Link to={`/bank/${b.id}`} className="btn-primary px-3 py-1.5 text-xs">Reconcile {s.unreconciledCount}</Link>}
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-ink-500">Balance in Tallyo</dt><dd className="text-xl font-bold tabular-nums">{fmtMoney(s.ledgerBalance)}</dd></div>
                  <div><dt className="text-ink-500">Statement balance</dt><dd className="text-xl font-bold tabular-nums">{fmtMoney(s.statementBalance)}</dd>{s.lastStatementDate && <dd className="text-xs text-ink-500">as of {fmtDate(s.lastStatementDate)}</dd>}</div>
                  <div><dt className="text-ink-500">Reconciled (statement)</dt><dd className="tabular-nums">{fmtMoney(s.reconciledStatement)}</dd></div>
                  <div><dt className="text-ink-500">Reconciled (Tallyo)</dt><dd className={`tabular-nums ${s.reconciledLedger === s.reconciledStatement ? 'text-brand-700 dark:text-brand-300' : 'text-coral-600'}`}>{fmtMoney(s.reconciledLedger)} {s.reconciledLedger === s.reconciledStatement ? '✓' : '≠'}</dd></div>
                </dl>
              </div>
            </div>
          ))}
        </div>
      )}
      {transferOpen && <TransferModal onClose={() => setTransferOpen(false)} />}
    </div>
  );
}

function TransferModal({ onClose }: { onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState<Pence | null>(null);
  const [date, setDate] = useState(today());
  const { run, busy } = useAction();
  const opts = (banks ?? []).map((b) => ({ value: b.id, label: b.name }));
  return (
    <Modal title="Transfer between accounts" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await transfer(from || opts[0]?.value, to || opts[1]?.value, amount ?? 0, date); onClose(); }, 'Transfer recorded')}>Transfer</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="From" value={from || opts[0]?.value} onChange={setFrom} options={opts} />
        <SelectField label="To" value={to || opts[1]?.value} onChange={setTo} options={opts} />
        <Field label="Amount"><MoneyInput ariaLabel="Transfer amount" value={amount} onChange={setAmount} /></Field>
        <TextField label="Date" type="date" value={date} onChange={setDate} />
      </div>
    </Modal>
  );
}

type BTab = 'reconcile' | 'statement' | 'ledger' | 'import';

export function BankAccountPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as BTab) ?? 'reconcile';
  const bank = useLiveQuery(() => db.bankAccounts.get(id!), [id]);
  const summary = useLiveQuery(() => bankSummary(id!), [id]);
  const stmts = useLiveQuery(() => db.statementLines.where('bankAccountId').equals(id!).toArray(), [id]);
  const { can } = useApp();
  const { run, busy } = useAction();
  const [money, setMoney] = useState<'IN' | 'OUT' | null>(null);
  const [addLine, setAddLine] = useState(false);
  if (bank === undefined) return <Loading />;
  if (!bank) return <NotFound />;
  const open = (stmts ?? []).filter((s) => !s.reconciled).sort((a, b) => (a.date < b.date ? -1 : 1));
  return (
    <div>
      <PageHeader title={bank.name} back={{ to: '/bank', label: 'Bank accounts' }}
        subtitle={summary && <>Statement {fmtMoney(summary.statementBalance)} · In Tallyo {fmtMoney(summary.ledgerBalance)} · Reconciled {fmtMoney(summary.reconciledStatement)}</>}
        actions={can('bank') && <>
          {bank.feed === 'DEMO' && <button className="btn-secondary" disabled={busy} onClick={() => run(async () => { const n = await refreshFeed(bank.id); return n; }, 'Demo feed refreshed')}><Icon name="refresh" className="h-4 w-4" />Refresh feed</button>}
          <button className="btn-secondary" onClick={() => setMoney('OUT')}>Spend money</button>
          <button className="btn-secondary" onClick={() => setMoney('IN')}>Receive money</button>
          <button className="btn-ghost" onClick={() => setAddLine(true)}>Add statement line</button>
        </>} />
      {!can('bank') && <ReadOnlyNotice />}
      <Tabs value={tab} onChange={(v) => setParams({ tab: v })} tabs={[{ value: 'reconcile', label: 'Reconcile', count: open.length }, { value: 'statement', label: 'Statement lines', count: stmts?.length }, { value: 'ledger', label: 'Account transactions' }, { value: 'import', label: 'Import statement' }]} />
      {tab === 'reconcile' && (!stmts ? <Loading /> : open.length === 0 ? <div className="card"><Empty icon="check" title="All reconciled" body="Import a statement or refresh the demo feed to get new lines." /></div> : (
        <div className="space-y-3">{open.map((s) => <ReconcileRow key={s.id} s={s} editable={can('bank')} />)}</div>
      ))}
      {tab === 'statement' && <StatementTab stmts={stmts} editable={can('bank')} />}
      {tab === 'ledger' && <LedgerTab bankId={bank.id} />}
      {tab === 'import' && <ImportTab bankId={bank.id} onDone={() => setParams({ tab: 'reconcile' })} />}
      {money && <MoneyModal bankId={bank.id} direction={money} onClose={() => setMoney(null)} />}
      {addLine && <AddLineModal bankId={bank.id} onClose={() => setAddLine(false)} />}
    </div>
  );
}

type Mode = 'match' | 'create' | 'transfer';
interface CreateLine { kind: 'account' | 'doc'; accountId: string; taxCode: string; amount: Pence | null; description: string; docId: string }

function ReconcileRow({ s, editable }: { s: StatementLine; editable: boolean }) {
  const [mode, setMode] = useState<Mode>('match');
  const [open, setOpen] = useState(false);
  const sugg = useLiveQuery(() => suggestionsFor(s), [s.id]);
  const { run, busy } = useAction();
  const best = sugg?.[0];
  const isIn = s.amount > 0;
  return (
    <div className="card overflow-hidden" data-testid="reconcile-row">
      <div className="grid gap-3 p-4 md:grid-cols-[1fr,auto,1.3fr] md:items-center">
        <div className="min-w-0">
          <div className="text-xs text-ink-500">{fmtDate(s.date)} · {s.source === 'FEED' ? 'Demo feed' : s.source === 'IMPORT' ? 'Imported' : s.source === 'MANUAL' ? 'Manual' : 'Statement'}</div>
          <div className="truncate font-semibold">{s.description}</div>
          {s.reference && <div className="text-xs text-ink-500">{s.reference}</div>}
          <div className={`mt-1 text-lg font-bold tabular-nums ${isIn ? 'text-brand-700 dark:text-brand-300' : 'text-ink-900 dark:text-white'}`}>{isIn ? 'In ' : 'Out '}{fmtMoney(Math.abs(s.amount))}</div>
        </div>
        <div className="hidden text-ink-300 md:block"><Icon name="link" /></div>
        <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-800/50">
          {!sugg ? <span className="text-sm text-ink-500">Looking for matches…</span> : best ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-sm"><div className="text-xs font-semibold uppercase text-brand-700 dark:text-brand-300">{best.kind === 'line' ? 'Match found' : best.kind === 'doc' ? `Pay ${isIn ? 'invoice' : 'bill'}` : 'Bank rule'}</div><div className="truncate">{best.label}</div></div>
              {editable && <button className="btn-primary px-4" disabled={busy} onClick={() => run(async () => {
                if (best.kind === 'line') await reconcileMatch(s.id, best.lineIds!);
                else if (best.kind === 'doc') await reconcileSplit(s.id, [{ type: 'doc', docId: best.docId!, amount: best.amount }]);
                else await applyRule(s.id, best.rule!);
              }, 'Reconciled')}>OK</button>}
            </div>
          ) : <span className="text-sm text-ink-500">No automatic match. Find, create or transfer below.</span>}
          {editable && <button className="link mt-2 text-xs" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide options' : 'More options: find, create, split, transfer'}</button>}
        </div>
      </div>
      {open && editable && (
        <div className="border-t border-ink-100 p-4 dark:border-ink-800">
          <Tabs value={mode} onChange={setMode} tabs={[{ value: 'match', label: 'Find & match' }, { value: 'create', label: 'Create / split' }, { value: 'transfer', label: 'Transfer' }]} />
          {mode === 'match' && <MatchPanel s={s} />}
          {mode === 'create' && <CreatePanel s={s} />}
          {mode === 'transfer' && <TransferPanel s={s} />}
        </div>
      )}
    </div>
  );
}

function MatchPanel({ s }: { s: StatementLine }) {
  const lines = useLiveQuery(async () => {
    const ls = await unreconciledBankLines(s.bankAccountId);
    const js = new Map((await db.journals.bulkGet(ls.map((l) => l.journalId))).filter(Boolean).map((j) => [j!.id, j!]));
    return ls.map((l) => ({ l, j: js.get(l.journalId) })).sort((a, b) => Math.abs(a.l.debit - a.l.credit - s.amount) - Math.abs(b.l.debit - b.l.credit - s.amount));
  }, [s.id]);
  const docs = useLiveQuery(async () => {
    const out = await computeOutstanding();
    const kinds = s.amount > 0 ? ['INV', 'PCN'] : ['BILL', 'SCN'];
    const ds = (await db.docs.where('status').equals('APPROVED').toArray()).filter((d) => kinds.includes(d.kind) && d.currency === 'GBP');
    return ds.map((d) => ({ d, due: out.get(d.id)?.base ?? 0 })).filter((x) => x.due > 0).sort((a, b) => Math.abs(a.due - Math.abs(s.amount)) - Math.abs(b.due - Math.abs(s.amount)));
  }, [s.id]);
  const contacts = useContacts();
  const [selLines, setSelLines] = useState<string[]>([]);
  const [selDocs, setSelDocs] = useState<Record<string, Pence>>({});
  const [q, setQ] = useState('');
  const { run, busy } = useAction();
  const lineTotal = (lines ?? []).filter((x) => selLines.includes(x.l.id)).reduce((a, x) => a + x.l.debit - x.l.credit, 0);
  const docTotal = Object.values(selDocs).reduce((a, v) => a + v, 0) * Math.sign(s.amount);
  const n = q.toLowerCase();
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Existing transactions in Tallyo</h3>
        <input className="input mb-2" placeholder="Filter by text or amount" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter transactions" />
        <div className="max-h-64 overflow-y-auto rounded-lg border border-ink-200 dark:border-ink-800">
          {!lines ? <Loading /> : lines.length === 0 ? <p className="p-3 text-sm text-ink-500">No unreconciled entries on this account.</p> : lines.filter(({ l, j }) => !n || `${j?.narration} ${(Math.abs(l.debit - l.credit) / 100).toFixed(2)}`.toLowerCase().includes(n)).slice(0, 60).map(({ l, j }) => (
            <label key={l.id} className="flex cursor-pointer items-center gap-2 border-b border-ink-100 px-3 py-2 text-sm last:border-0 dark:border-ink-800">
              <input type="checkbox" checked={selLines.includes(l.id)} onChange={(e) => setSelLines((x) => (e.target.checked ? [...x, l.id] : x.filter((y) => y !== l.id)))} />
              <span className="min-w-0 flex-1"><span className="block truncate">{j?.narration}</span><span className="text-xs text-ink-500">{fmtDate(l.date)}</span></span>
              <Money p={l.debit - l.credit} colour />
            </label>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between text-sm"><span>Selected {fmtMoney(lineTotal)} of {fmtMoney(s.amount)}</span>
          <button className="btn-primary" disabled={busy || selLines.length === 0} onClick={() => run(() => reconcileMatch(s.id, selLines), 'Matched and reconciled')}>Reconcile</button></div>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">Outstanding {s.amount > 0 ? 'invoices' : 'bills'} (creates a payment)</h3>
        <div className="max-h-72 overflow-y-auto rounded-lg border border-ink-200 dark:border-ink-800">
          {!docs ? <Loading /> : docs.length === 0 ? <p className="p-3 text-sm text-ink-500">Nothing outstanding.</p> : docs.slice(0, 40).map(({ d, due }) => (
            <div key={d.id} className="flex items-center gap-2 border-b border-ink-100 px-3 py-2 text-sm last:border-0 dark:border-ink-800">
              <input type="checkbox" aria-label={`Select ${d.number}`} checked={d.id in selDocs} onChange={(e) => setSelDocs((x) => { const y = { ...x }; if (e.target.checked) y[d.id] = Math.min(due, Math.abs(s.amount)); else delete y[d.id]; return y; })} />
              <span className="min-w-0 flex-1"><span className="block truncate">{d.number} · {contacts?.byId.get(d.contactId)?.name}</span><span className="text-xs text-ink-500">due {fmtMoney(due)}</span></span>
              {d.id in selDocs && <MoneyInput className="input w-28 py-1" ariaLabel={`Amount for ${d.number}`} value={selDocs[d.id]} onChange={(p) => setSelDocs((x) => ({ ...x, [d.id]: p ?? 0 }))} />}
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between text-sm"><span>Selected {fmtMoney(docTotal)} of {fmtMoney(s.amount)}</span>
          <button className="btn-primary" disabled={busy || Object.keys(selDocs).length === 0} onClick={() => run(() => reconcileSplit(s.id, Object.entries(selDocs).map(([docId, amount]) => ({ type: 'doc', docId, amount }))), 'Payment created and reconciled')}>Pay & reconcile</button></div>
      </div>
    </div>
  );
}

function CreatePanel({ s }: { s: StatementLine }) {
  const isIn = s.amount > 0;
  const [contactId, setContactId] = useState('');
  const [lines, setLines] = useState<CreateLine[]>([{ kind: 'account', accountId: '', taxCode: isIn ? 'S20' : 'S20P', amount: Math.abs(s.amount), description: s.description, docId: '' }]);
  const docs = useLiveQuery(async () => {
    const out = await computeOutstanding();
    const kinds = isIn ? ['INV'] : ['BILL'];
    return (await db.docs.where('status').equals('APPROVED').toArray()).filter((d) => kinds.includes(d.kind) && d.currency === 'GBP').map((d) => ({ d, due: out.get(d.id)?.base ?? 0 })).filter((x) => x.due > 0);
  }, [s.id]);
  const { run, busy } = useAction();
  const [error, setError] = useState('');
  const total = lines.reduce((a, l) => a + (l.amount ?? 0), 0);
  const remaining = Math.abs(s.amount) - total;
  const up = (i: number, p: Partial<CreateLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <div>
      {error && <div className="mb-3"><ErrorBox error={error} /></div>}
      <div className="mb-3 max-w-sm"><Field label="Contact (optional)"><ContactSelect value={contactId} onChange={setContactId} /></Field></div>
      <div className="space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="grid gap-2 rounded-lg border border-ink-200 p-2 dark:border-ink-800 md:grid-cols-[130px,1fr,1fr,140px,36px] md:items-center">
            <select className="input py-1.5" aria-label={`Line ${i + 1} type`} value={l.kind} onChange={(e) => up(i, { kind: e.target.value as CreateLine['kind'] })}><option value="account">Account</option><option value="doc">{isIn ? 'Invoice' : 'Bill'}</option></select>
            {l.kind === 'account' ? <>
              <AccountSelect className="input py-1.5" ariaLabel={`Line ${i + 1} account`} value={l.accountId} onChange={(v, a) => up(i, { accountId: v, taxCode: a?.defaultTaxCode && (isIn ? !a.defaultTaxCode.endsWith('P') : true) ? a.defaultTaxCode : l.taxCode })} />
              <TaxSelect className="input py-1.5" ariaLabel={`Line ${i + 1} VAT`} kind={isIn ? 'SALES' : 'PURCHASE'} date={s.date} value={l.taxCode} onChange={(v) => up(i, { taxCode: v })} />
            </> : (
              <select className="input py-1.5 md:col-span-2" aria-label={`Line ${i + 1} document`} value={l.docId} onChange={(e) => { const d = docs?.find((x) => x.d.id === e.target.value); up(i, { docId: e.target.value, amount: d ? Math.min(d.due, (l.amount ?? 0) || d.due) : l.amount }); }}>
                <option value="">Choose…</option>{(docs ?? []).map(({ d, due }) => <option key={d.id} value={d.id}>{d.number} (due {fmtMoney(due)})</option>)}
              </select>
            )}
            <MoneyInput className="input py-1.5" ariaLabel={`Line ${i + 1} amount`} value={l.amount} onChange={(p) => up(i, { amount: p })} />
            <button className="btn-ghost p-1.5" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Icon name="trash" className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button className="btn-ghost" onClick={() => setLines((ls) => [...ls, { kind: 'account', accountId: '', taxCode: isIn ? 'S20' : 'S20P', amount: remaining > 0 ? remaining : null, description: s.description, docId: '' }])}><Icon name="split" className="h-4 w-4" />Split: add line</button>
        <div className="flex items-center gap-3 text-sm">
          <span className={remaining === 0 ? 'text-brand-700' : 'text-coral-600'}>{remaining === 0 ? 'Balanced' : `${fmtMoney(Math.abs(remaining))} ${remaining > 0 ? 'left to allocate' : 'over'}`}</span>
          <button className="btn-primary" disabled={busy || remaining !== 0} onClick={() => run(async () => {
            setError('');
            const parts: SplitPart[] = lines.map((l) => (l.kind === 'doc' ? { type: 'doc', docId: l.docId, amount: l.amount ?? 0 } : { type: 'account', accountId: l.accountId, taxCode: l.taxCode, amount: l.amount ?? 0, description: l.description })) as SplitPart[];
            if (parts.some((p) => (p.type === 'doc' ? !p.docId : !p.accountId))) { setError('Complete every line'); throw new Error('Complete every line'); }
            await reconcileSplit(s.id, parts, { contactId: contactId || undefined });
          }, 'Created and reconciled')}>Create & reconcile</button>
        </div>
      </div>
    </div>
  );
}

function TransferPanel({ s }: { s: StatementLine }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const others = (banks ?? []).filter((b) => b.id !== s.bankAccountId);
  const [other, setOther] = useState('');
  const { run, busy } = useAction();
  if (others.length === 0) return <p className="text-sm text-ink-500">Add another bank account to record transfers.</p>;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SelectField className="min-w-[220px]" label={s.amount < 0 ? 'Transfer to' : 'Transfer from'} value={other || others[0].id} onChange={setOther} options={others.map((b) => ({ value: b.id, label: b.name }))} />
      <button className="btn-primary" disabled={busy} onClick={() => run(() => reconcileTransfer(s.id, other || others[0].id), 'Transfer recorded and reconciled')}>Record transfer</button>
    </div>
  );
}

function StatementTab({ stmts, editable }: { stmts: StatementLine[] | undefined; editable: boolean }) {
  const { run } = useAction();
  const app = useApp();
  return (
    <div className="card">
      <DataTable rows={stmts} rowKey={(s) => s.id} search={(s) => `${s.description} ${s.reference ?? ''} ${(Math.abs(s.amount) / 100).toFixed(2)}`} initialSort={{ key: 'date', dir: -1 }}
        empty={<Empty icon="bank" title="No statement lines" body="Import a CSV or refresh the demo feed." />}
        columns={[
          { key: 'date', header: 'Date', sort: (s) => s.date, render: (s) => fmtDate(s.date) },
          { key: 'desc', header: 'Description', render: (s) => <div><div>{s.description}</div><div className="text-xs text-ink-500">{s.source.toLowerCase()}{s.reference ? ` · ${s.reference}` : ''}</div></div> },
          { key: 'amt', header: 'Amount', align: 'right', sort: (s) => s.amount, render: (s) => <Money p={s.amount} colour /> },
          { key: 'st', header: 'Status', render: (s) => (s.reconciled ? <span className="text-brand-700 dark:text-brand-300">Reconciled</span> : <span className="text-coral-600">Unreconciled</span>) },
          { key: 'act', header: '', render: (s) => editable && (s.reconciled ? (
            <button className="btn-ghost px-2 py-1 text-xs" onClick={async () => { if (await app.confirm('Undo this reconciliation?', { body: 'Entries created from this line are reversed. Matched entries stay in the books and become unreconciled.', confirm: 'Undo' })) run(() => undoReconcile(s.id), 'Reconciliation undone'); }}><Icon name="undo" className="h-3.5 w-3.5" />Undo</button>
          ) : <button className="btn-ghost px-2 py-1 text-xs text-coral-600" onClick={async () => { if (await app.confirm('Delete this statement line?', { danger: true, confirm: 'Delete' })) run(() => deleteStatementLine(s.id), 'Deleted'); }}>Delete</button>) },
        ]} />
    </div>
  );
}

function LedgerTab({ bankId }: { bankId: string }) {
  const data = useLiveQuery(async () => {
    const lines = (await db.lines.where('accountId').equals(bankId).toArray()).sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? -1 : 1));
    const js = new Map((await db.journals.bulkGet([...new Set(lines.map((l) => l.journalId))])).filter(Boolean).map((j) => [j!.id, j!]));
    const stmts = await db.statementLines.where('bankAccountId').equals(bankId).toArray();
    const rec = new Set(stmts.flatMap((s) => s.matchedLineIds));
    let bal = 0;
    return lines.map((l) => { bal += l.debit - l.credit; return { l, j: js.get(l.journalId), bal, rec: rec.has(l.id) || js.get(l.journalId)?.source === 'OPENING' }; });
  }, [bankId]);
  return (
    <div className="card">
      <DataTable rows={data?.slice().reverse()} rowKey={(r) => r.l.id} search={(r) => `${r.j?.narration} ${(Math.abs(r.l.debit - r.l.credit) / 100).toFixed(2)}`}
        columns={[
          { key: 'date', header: 'Date', render: (r) => fmtDate(r.l.date) },
          { key: 'desc', header: 'Description', render: (r) => <Link className="link" to={`/journals/${r.l.journalId}`}>{r.j?.narration}</Link> },
          { key: 'in', header: 'Received', align: 'right', render: (r) => (r.l.debit ? fmtMoney(r.l.debit) : '') },
          { key: 'out', header: 'Spent', align: 'right', render: (r) => (r.l.credit ? fmtMoney(r.l.credit) : '') },
          { key: 'bal', header: 'Balance', align: 'right', hideSm: true, render: (r) => fmtMoney(r.bal) },
          { key: 'rec', header: 'Rec.', render: (r) => (r.rec ? <span title="Reconciled" className="text-brand-600">✓</span> : '') },
        ]} />
    </div>
  );
}

function ImportTab({ bankId, onDone }: { bankId: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const parsed = useMemo(() => (text.trim() ? parseCsv(text) : null), [text]);
  const [map, setMap] = useState<CsvMapping>({ date: '', description: '', amount: '', dateFormat: 'DMY' });
  const [result, setResult] = useState('');
  const { run, busy } = useAction();
  const headers = parsed?.headers ?? [];
  const guess = (re: RegExp) => headers.find((h) => re.test(h)) ?? '';
  const m: CsvMapping = { date: map.date || guess(/date/i), description: map.description || guess(/desc|narr|details|payee/i), amount: map.amount ?? guess(/^amount|value/i), moneyIn: map.moneyIn || guess(/in|credit|paid in/i), moneyOut: map.moneyOut || guess(/out|debit|paid out/i), reference: map.reference || guess(/ref/i), dateFormat: map.dateFormat };
  const sample = 'Date,Description,Amount,Reference\n' + [`${today().slice(8, 10)}/${today().slice(5, 7)}/${today().slice(0, 4)},CARD PAYMENT STATIONERY HUT,-18.40,4471`, `${today().slice(8, 10)}/${today().slice(5, 7)}/${today().slice(0, 4)},FASTER PAYMENT RECEIVED,250.00,`].join('\n');
  const opt = [{ value: '', label: '(none)' }, ...headers.map((h) => ({ value: h, label: h }))];
  return (
    <div className="card p-5">
      <p className="text-sm text-ink-500">Upload a CSV statement from your bank. Duplicate lines (same date, amount and description) are skipped.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <label className="btn-secondary cursor-pointer"><Icon name="upload" className="h-4 w-4" />Choose CSV<input type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} /></label>
        <button className="btn-ghost" onClick={() => setText(sample)}>Use a sample</button>
      </div>
      <textarea className="input mt-3 h-28 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder="…or paste CSV here" aria-label="Statement CSV" />
      {parsed && (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <SelectField label="Date column" value={m.date} onChange={(v) => setMap({ ...map, date: v })} options={opt} />
            <SelectField label="Date format" value={m.dateFormat} onChange={(v) => setMap({ ...map, dateFormat: v as CsvMapping['dateFormat'] })} options={[{ value: 'DMY', label: 'DD/MM/YYYY' }, { value: 'YMD', label: 'YYYY-MM-DD' }, { value: 'MDY', label: 'MM/DD/YYYY' }]} />
            <SelectField label="Description" value={m.description} onChange={(v) => setMap({ ...map, description: v })} options={opt} />
            <SelectField label="Amount (signed)" value={m.amount} onChange={(v) => setMap({ ...map, amount: v })} options={opt} />
            {!m.amount && <SelectField label="Money in" value={m.moneyIn} onChange={(v) => setMap({ ...map, moneyIn: v })} options={opt} />}
            {!m.amount && <SelectField label="Money out" value={m.moneyOut} onChange={(v) => setMap({ ...map, moneyOut: v })} options={opt} />}
            <SelectField label="Reference" value={m.reference} onChange={(v) => setMap({ ...map, reference: v })} options={opt} />
          </div>
          <p className="mt-3 text-sm">{parsed.rows.length} row(s) found. Preview: {parsed.rows.slice(0, 2).map((r) => `${r[m.date]} ${r[m.description]} ${r[m.amount ?? ''] ?? ''}`).join(' | ')}</p>
          {result && <p className="mt-2 rounded-lg bg-brand-50 p-3 text-sm dark:bg-brand-900/30" role="status">{result}</p>}
          <button className="btn-primary mt-3" disabled={busy || !m.date || !m.description} onClick={() => run(async () => {
            const r = await importStatement(bankId, parsed.rows, m);
            setResult(`${r.added} added, ${r.dupes} duplicate(s) skipped${r.errors.length ? `, ${r.errors.length} problem(s): ${r.errors.slice(0, 3).join('; ')}` : ''}.`);
            if (r.added) setTimeout(onDone, 900);
          })}>Import statement</button>
        </>
      )}
    </div>
  );
}

function MoneyModal({ bankId, direction, onClose }: { bankId: string; direction: 'IN' | 'OUT'; onClose: () => void }) {
  const [date, setDate] = useState(today());
  const [contactId, setContactId] = useState('');
  const [reference, setReference] = useState('');
  const [accountId, setAccountId] = useState('');
  const [taxCode, setTaxCode] = useState(direction === 'IN' ? 'S20' : 'S20P');
  const [amount, setAmount] = useState<Pence | null>(null);
  const { run, busy } = useAction();
  return (
    <Modal title={direction === 'IN' ? 'Receive money' : 'Spend money'} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await postBankTransaction({ bankAccountId: bankId, date, direction, contactId: contactId || undefined, reference, lines: [{ accountId, taxCode, amount: amount ?? 0, description: reference }] }); onClose(); }, 'Transaction posted')}>Save</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Contact"><ContactSelect value={contactId} onChange={setContactId} /></Field>
        <TextField label="Description" value={reference} onChange={setReference} className="sm:col-span-2" />
        <Field label="Account"><AccountSelect value={accountId} onChange={(v, a) => { setAccountId(v); if (a?.defaultTaxCode) setTaxCode(a.defaultTaxCode); }} /></Field>
        <Field label="VAT"><TaxSelect kind={direction === 'IN' ? 'SALES' : 'PURCHASE'} date={date} value={taxCode} onChange={setTaxCode} /></Field>
        <Field label="Amount (VAT inclusive)"><MoneyInput ariaLabel="Amount" value={amount} onChange={setAmount} /></Field>
      </div>
    </Modal>
  );
}

function AddLineModal({ bankId, onClose }: { bankId: string; onClose: () => void }) {
  const [date, setDate] = useState(today());
  const [desc, setDesc] = useState('');
  const [amount, setAmount] = useState<Pence | null>(null);
  const { run, busy } = useAction();
  return (
    <Modal title="Add statement line" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { if (!desc.trim()) throw new Error('Enter a description'); await addStatementLine(bankId, date, desc, amount ?? 0); onClose(); }, 'Statement line added')}>Add</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Amount (negative = money out)"><MoneyInput ariaLabel="Statement amount" value={amount} onChange={setAmount} /></Field>
        <TextField label="Description" value={desc} onChange={setDesc} className="sm:col-span-2" />
      </div>
    </Modal>
  );
}

export { Card };
