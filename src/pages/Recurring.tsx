import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import type { DocLine, Recurring as Rec } from '../db/types';
import { addMonths, fmtDate, startOfMonth, today } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney } from '../lib/money';
import { calcDoc } from '../ledger/vat';
import { runRecurring, saveRecurring } from '../services/recurring';
import { useAction, useApp } from '../state/app';
import { useContacts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountSelect, ContactSelect, DataTable, Empty, Field, Modal, MoneyInput, PageHeader, SelectField, TaxSelect, TextField } from '../ui/kit';

export default function Recurring() {
  const list = useLiveQuery(() => db.recurring.toArray(), []);
  const rates = useLiveQuery(() => db.vatRates.toArray(), []);
  const contacts = useContacts();
  const [edit, setEdit] = useState<Partial<Rec> | null>(null);
  const { run, busy } = useAction();
  const { can } = useApp();
  const total = (r: Rec) => { try { return rates ? calcDoc(r.lines, r.amountsAre, rates, r.nextDate).total : 0; } catch { return 0; } };
  return (
    <div>
      <PageHeader title="Recurring invoices & bills" subtitle="Schedules generate documents automatically when you open Tallyo on or after the next date."
        actions={can('sales') && <>
          <button className="btn-secondary" disabled={busy} onClick={() => run(async () => { const d = await runRecurring(); return d; }, 'Schedules run')}><Icon name="refresh" className="h-4 w-4" />Run due now</button>
          <button className="btn-primary" onClick={() => setEdit({ kind: 'INV', everyN: 1, unit: 'MONTH', nextDate: startOfMonth(addMonths(today(), 1)), dueDays: 30, approve: false, active: true, amountsAre: 'EXCLUSIVE', currency: 'GBP', lines: [{ id: uid('dl_'), description: '', qty: 1, unitPrice: 0, accountId: 'acc_4000', taxCode: 'S20' }] })}><Icon name="plus" className="h-4 w-4" />New schedule</button>
        </>} />
      <div className="card">
        <DataTable rows={list} rowKey={(r) => r.id} onRowClick={can('sales') ? (r) => setEdit(r) : undefined}
          empty={<Empty icon="repeat" title="No recurring schedules" body="Retainers, rent and subscriptions are good candidates." />}
          columns={[
            { key: 'name', header: 'Name', render: (r) => <div><div className="font-medium">{r.name}</div><div className="text-xs text-ink-500">{r.kind === 'INV' ? 'Invoice' : 'Bill'} · {contacts?.byId.get(r.contactId)?.name}</div></div> },
            { key: 'freq', header: 'Every', render: (r) => `${r.everyN} ${r.unit.toLowerCase()}${r.everyN > 1 ? 's' : ''}` },
            { key: 'next', header: 'Next', render: (r) => fmtDate(r.nextDate) },
            { key: 'mode', header: 'Creates', hideSm: true, render: (r) => (r.approve ? 'Approved' : 'Draft') },
            { key: 'amt', header: 'Amount', align: 'right', render: (r) => fmtMoney(total(r), r.currency) },
            { key: 'st', header: 'Status', render: (r) => (r.active ? 'Active' : 'Ended') },
          ]} />
      </div>
      {edit && <RecModal rec={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function RecModal({ rec, onClose }: { rec: Partial<Rec>; onClose: () => void }) {
  const [r, setR] = useState(rec);
  const { run, busy } = useAction();
  const lines = r.lines ?? [];
  const setLine = (i: number, p: Partial<DocLine>) => setR({ ...r, lines: lines.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  const sales = r.kind === 'INV';
  return (
    <Modal wide title={rec.id ? 'Edit schedule' : 'New recurring schedule'} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await saveRecurring(r as Rec); onClose(); }, 'Schedule saved')}>Save</button></>}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label="Name" value={r.name} onChange={(v) => setR({ ...r, name: v })} />
        <SelectField label="Type" value={r.kind} onChange={(v) => setR({ ...r, kind: v as Rec['kind'], lines: lines.map((l) => ({ ...l, taxCode: v === 'INV' ? 'S20' : 'S20P', accountId: v === 'INV' ? 'acc_4000' : 'acc_5010' })) })} options={[{ value: 'INV', label: 'Sales invoice' }, { value: 'BILL', label: 'Bill' }]} />
        <Field label="Contact"><ContactSelect value={r.contactId} onChange={(v) => setR({ ...r, contactId: v })} role={sales ? 'customer' : 'supplier'} /></Field>
        <TextField label="Repeat every" type="number" min={1} value={r.everyN} onChange={(v) => setR({ ...r, everyN: Math.max(1, Number(v) || 1) })} />
        <SelectField label="Unit" value={r.unit} onChange={(v) => setR({ ...r, unit: v as Rec['unit'] })} options={[{ value: 'MONTH', label: 'Month(s)' }, { value: 'WEEK', label: 'Week(s)' }]} />
        <TextField label="Next date" type="date" value={r.nextDate} onChange={(v) => setR({ ...r, nextDate: v })} />
        <TextField label="End date (optional)" type="date" value={r.endDate} onChange={(v) => setR({ ...r, endDate: v || undefined })} />
        <TextField label="Due after (days)" type="number" min={0} value={r.dueDays} onChange={(v) => setR({ ...r, dueDays: Number(v) || 0 })} />
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={!!r.approve} onChange={(e) => setR({ ...r, approve: e.target.checked })} />Approve automatically</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!r.active} onChange={(e) => setR({ ...r, active: e.target.checked })} />Active</label>
      </div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Lines (tax exclusive)</h3>
      <div className="space-y-2">
        {lines.map((l, i) => (
          <div key={l.id} className="grid gap-2 sm:grid-cols-[2fr,70px,120px,1.5fr,1.2fr,auto]">
            <input className="input" aria-label="Description" placeholder="Description" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
            <input className="input text-right" aria-label="Quantity" value={l.qty} onChange={(e) => setLine(i, { qty: Number(e.target.value) || 0 })} />
            <MoneyInput ariaLabel="Unit price" value={l.unitPrice} onChange={(p) => setLine(i, { unitPrice: p ?? 0 })} />
            <AccountSelect ariaLabel="Account" value={l.accountId} onChange={(v) => setLine(i, { accountId: v })} />
            <TaxSelect ariaLabel="VAT" kind={sales ? 'SALES' : 'PURCHASE'} date={r.nextDate ?? today()} value={l.taxCode} onChange={(v) => setLine(i, { taxCode: v })} />
            <button className="btn-ghost p-2" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setR({ ...r, lines: lines.filter((_, j) => j !== i) })}><Icon name="trash" className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button className="btn-ghost mt-2" onClick={() => setR({ ...r, lines: [...lines, { id: uid('dl_'), description: '', qty: 1, unitPrice: 0, accountId: sales ? 'acc_4000' : 'acc_5010', taxCode: sales ? 'S20' : 'S20P' }] })}><Icon name="plus" className="h-4 w-4" />Add line</button>
    </Modal>
  );
}
