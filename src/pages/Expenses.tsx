import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Expense } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney, type Pence } from '../lib/money';
import { recordExpense, voidExpense } from '../services/accounting';
import { postBankTransaction } from '../services/bank';
import { useAction, useApp } from '../state/app';
import { useAccounts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountSelect, Badge, DataTable, Empty, Field, Modal, Money, MoneyInput, PageHeader, SelectField, Stat, TaxSelect, TextField } from '../ui/kit';

export default function Expenses() {
  const expenses = useLiveQuery(() => db.expenses.toArray(), []);
  const accounts = useAccounts();
  const claimsBal = useLiveQuery(async () => (await db.lines.where('accountId').equals('acc_2250').toArray()).reduce((a, l) => a + l.credit - l.debit, 0), []);
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(!!params.get('new'));
  const [view, setView] = useState<Expense | null>(null);
  const [reimburse, setReimburse] = useState(false);
  const { can } = useApp();
  const thisMonth = (expenses ?? []).filter((e) => e.status === 'POSTED' && e.date.slice(0, 7) === today().slice(0, 7)).reduce((a, e) => a + e.total, 0);
  return (
    <div>
      <PageHeader title="Expenses" subtitle="Receipts paid by card, cash or out of staff pockets."
        actions={can('purchases') && <>{(claimsBal ?? 0) > 0 && <button className="btn-secondary" onClick={() => setReimburse(true)}>Reimburse claims</button>}<button className="btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="h-4 w-4" />New expense</button></>} />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Spent this month" value={fmtMoney(thisMonth)} />
        <Stat label="Owed to staff" value={fmtMoney(claimsBal ?? 0)} tone={(claimsBal ?? 0) > 0 ? 'bad' : 'default'} />
        <Stat label="Receipts with images" value={(expenses ?? []).filter((e) => e.receiptId).length} />
      </div>
      <div className="card">
        <DataTable rows={expenses} rowKey={(e) => e.id} onRowClick={setView} search={(e) => `${e.payee} ${e.description} ${(e.total / 100).toFixed(2)}`} initialSort={{ key: 'date', dir: -1 }}
          empty={<Empty icon="receipt" title="No expenses yet" body="Snap a receipt and record it here." />}
          columns={[
            { key: 'date', header: 'Date', sort: (e) => e.date, render: (e) => fmtDate(e.date) },
            { key: 'payee', header: 'Paid to', sort: (e) => e.payee, render: (e) => <div><div className="font-medium">{e.payee}</div><div className="text-xs text-ink-500">{e.description}{e.claimant ? ` · claim by ${e.claimant}` : ''}</div></div> },
            { key: 'acc', header: 'Account', hideSm: true, render: (e) => accounts?.byId.get(e.accountId)?.name },
            { key: 'r', header: '', render: (e) => (e.receiptId ? <span title="Receipt attached"><Icon name="file" className="h-4 w-4 text-brand-600" /></span> : null) },
            { key: 'total', header: 'Total', align: 'right', sort: (e) => e.total, render: (e) => <Money p={e.total} /> },
            { key: 'st', header: 'Status', render: (e) => <Badge status={e.status === 'POSTED' ? 'PAID' : 'VOIDED'} label={e.status === 'POSTED' ? 'Posted' : 'Voided'} /> },
          ]} />
      </div>
      {open && <ExpenseModal onClose={() => { setOpen(false); if (params.get('new')) setParams({}); }} />}
      {view && <ExpenseView e={view} onClose={() => setView(null)} />}
      {reimburse && <ReimburseModal amount={claimsBal ?? 0} onClose={() => setReimburse(false)} />}
    </div>
  );
}

function ExpenseModal({ onClose }: { onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const [f, setF] = useState({ date: today(), payee: '', description: '', accountId: '', taxCode: 'S20P', paidFrom: '', claimant: '', projectId: '' });
  const [total, setTotal] = useState<Pence | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; name: string; dataUrl: string; type: string } | null>(null);
  const { run, busy } = useAction();
  const { toast } = useApp();
  const paidFrom = f.paidFrom || banks?.[0]?.id || '';
  return (
    <Modal wide title="New expense" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => {
      if (receipt) await db.files.put({ id: receipt.id, name: receipt.name, type: receipt.type, size: receipt.dataUrl.length, dataUrl: receipt.dataUrl, createdAt: new Date().toISOString() });
      await recordExpense({ date: f.date, payee: f.payee, description: f.description || f.payee, accountId: f.accountId, taxCode: f.taxCode, total: total ?? 0, paidFrom: paidFrom, claimant: paidFrom === 'acc_2250' ? f.claimant || undefined : undefined, receiptId: receipt?.id, projectId: f.projectId || undefined });
      onClose();
    }, 'Expense posted')}>Save expense</button></>}>
      <div className="grid gap-5 md:grid-cols-[1fr,220px]">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Paid to" required value={f.payee} onChange={(v) => setF({ ...f, payee: v })} />
          <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
          <TextField label="What for" value={f.description} onChange={(v) => setF({ ...f, description: v })} className="sm:col-span-2" />
          <Field label="Expense account"><AccountSelect value={f.accountId} onChange={(v, a) => setF({ ...f, accountId: v, taxCode: a?.defaultTaxCode ?? f.taxCode })} filter={(a) => a.type === 'EXPENSE' || a.subtype === 'FIXED_ASSET'} /></Field>
          <Field label="VAT"><TaxSelect kind="PURCHASE" date={f.date} value={f.taxCode} onChange={(v) => setF({ ...f, taxCode: v })} /></Field>
          <Field label="Total paid (inc. VAT)"><MoneyInput ariaLabel="Total paid" value={total} onChange={setTotal} /></Field>
          <SelectField label="Paid from" value={paidFrom} onChange={(v) => setF({ ...f, paidFrom: v })} options={[...(banks ?? []).map((b) => ({ value: b.id, label: b.name })), { value: 'acc_2250', label: 'Staff paid personally (expense claim)' }]} />
          {paidFrom === 'acc_2250' && <TextField label="Claimant" value={f.claimant} onChange={(v) => setF({ ...f, claimant: v })} />}
          {projects && projects.length > 0 && <SelectField label="Project" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} options={[{ value: '', label: 'None' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />}
        </div>
        <div>
          <span className="label">Receipt</span>
          <label className="flex h-56 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-ink-300 text-center text-sm text-ink-500 hover:border-brand-400 dark:border-ink-700">
            {receipt ? (receipt.type.startsWith('image/') ? <img src={receipt.dataUrl} alt="Receipt preview" className="max-h-48 rounded" /> : <span>{receipt.name}</span>) : <><Icon name="upload" className="h-6 w-6" />Upload a photo or PDF<span className="text-xs">Max 2 MB, stored in this browser</span></>}
            <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => {
              const file = e.target.files?.[0]; if (!file) return;
              if (file.size > 2_000_000) { toast('Receipts must be under 2 MB in this demo', 'error'); return; }
              const r = new FileReader(); r.onload = () => setReceipt({ id: uid('f_'), name: file.name, type: file.type, dataUrl: String(r.result) }); r.readAsDataURL(file);
            }} />
          </label>
          {receipt && <button className="btn-ghost mt-1 text-xs" onClick={() => setReceipt(null)}>Remove receipt</button>}
        </div>
      </div>
    </Modal>
  );
}

function ExpenseView({ e, onClose }: { e: Expense; onClose: () => void }) {
  const file = useLiveQuery(() => (e.receiptId ? db.files.get(e.receiptId) : undefined), [e.receiptId]);
  const { run, busy } = useAction();
  const app = useApp();
  return (
    <Modal title={`${e.payee} · ${fmtMoney(e.total)}`} onClose={onClose} footer={<>
      <Link className="btn-secondary" to={`/journals/${e.journalId}`}>View journal</Link>
      {e.status === 'POSTED' && app.can('purchases') && <button className="btn-danger" disabled={busy} onClick={async () => { if (await app.confirm('Void this expense?', { body: 'A reversing journal is posted.', danger: true, confirm: 'Void' })) run(async () => { await voidExpense(e.id); onClose(); }, 'Expense voided'); }}>Void</button>}
    </>}>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-ink-500">Date</dt><dd>{fmtDate(e.date)}</dd></div>
        <div><dt className="text-ink-500">VAT code</dt><dd>{e.taxCode}</dd></div>
        <div className="col-span-2"><dt className="text-ink-500">Description</dt><dd>{e.description}</dd></div>
        {e.claimant && <div><dt className="text-ink-500">Claimant</dt><dd>{e.claimant}</dd></div>}
      </dl>
      {file && (file.type.startsWith('image/') ? <img src={file.dataUrl} alt={`Receipt ${file.name}`} className="mt-4 max-h-80 rounded-lg" /> : <a className="link mt-4 block" href={file.dataUrl} download={file.name}>Download {file.name}</a>)}
    </Modal>
  );
}

function ReimburseModal({ amount, onClose }: { amount: Pence; onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [bank, setBank] = useState('');
  const [date, setDate] = useState(today());
  const { run, busy } = useAction();
  return (
    <Modal title="Reimburse staff expense claims" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await postBankTransaction({ bankAccountId: bank || banks![0].id, date, direction: 'OUT', reference: 'Expense claims reimbursed', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_2250', taxCode: 'NOVAT', amount }] }); onClose(); }, 'Claims reimbursed')}>Pay {fmtMoney(amount)}</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Pay from" value={bank || banks?.[0]?.id} onChange={setBank} options={(banks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
        <TextField label="Date" type="date" value={date} onChange={setDate} />
      </div>
    </Modal>
  );
}
