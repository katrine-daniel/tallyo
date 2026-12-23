import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import type { BankRule, RuleCondition } from '../db/types';
import { today } from '../lib/dates';
import { saveRule } from '../services/bank';
import { useAction, useApp } from '../state/app';
import { useAccounts, useContacts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountSelect, ContactSelect, DataTable, Empty, Field, Modal, PageHeader, SelectField, TaxSelect, TextField } from '../ui/kit';

export default function BankRules() {
  const rules = useLiveQuery(() => db.bankRules.orderBy('priority').toArray(), []);
  const accounts = useAccounts();
  const contacts = useContacts();
  const [edit, setEdit] = useState<Partial<BankRule> | null>(null);
  const { run } = useAction();
  const app = useApp();
  return (
    <div>
      <PageHeader title="Bank rules" back={{ to: '/bank', label: 'Bank accounts' }} subtitle="Rules suggest how to code statement lines that match your conditions. You still confirm each one."
        actions={app.can('bank') && <button className="btn-primary" onClick={() => setEdit({ direction: 'OUT', match: 'ALL', conditions: [{ field: 'description', op: 'contains', value: '' }], taxCode: 'S20P', priority: (rules?.length ?? 0) + 1, active: true })}><Icon name="plus" className="h-4 w-4" />New rule</button>} />
      <div className="card">
        <DataTable rows={rules} rowKey={(r) => r.id} onRowClick={app.can('bank') ? (r) => setEdit(r) : undefined}
          empty={<Empty icon="split" title="No bank rules" body="Create a rule for regular transactions like bank fees or subscriptions." />}
          columns={[
            { key: 'p', header: '#', render: (r) => r.priority },
            { key: 'name', header: 'Rule', render: (r) => <div><div className="font-medium">{r.name}</div><div className="text-xs text-ink-500">{r.direction === 'ANY' ? 'Money in or out' : r.direction === 'IN' ? 'Money in' : 'Money out'} where {r.conditions.map((c) => `${c.field} ${c.op} "${c.value}"`).join(r.match === 'ALL' ? ' and ' : ' or ')}</div></div> },
            { key: 'acc', header: 'Code to', render: (r) => `${accounts?.byId.get(r.accountId)?.code ?? ''} ${accounts?.byId.get(r.accountId)?.name ?? ''} · ${r.taxCode}${r.contactId ? ` · ${contacts?.byId.get(r.contactId)?.name}` : ''}` },
            { key: 'active', header: 'Active', render: (r) => (r.active ? 'Yes' : 'No') },
            { key: 'del', header: '', render: (r) => app.can('bank') && <button className="btn-ghost px-2 py-1 text-xs text-coral-600" onClick={async (e) => { e.stopPropagation(); if (await app.confirm(`Delete rule "${r.name}"?`, { danger: true, confirm: 'Delete' })) run(() => db.bankRules.delete(r.id), 'Rule deleted'); }}>Delete</button> },
          ]} />
      </div>
      {edit && <RuleModal rule={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function RuleModal({ rule, onClose }: { rule: Partial<BankRule>; onClose: () => void }) {
  const [r, setR] = useState(rule);
  const { run, busy } = useAction();
  const conds = r.conditions ?? [];
  const setCond = (i: number, p: Partial<RuleCondition>) => setR({ ...r, conditions: conds.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  return (
    <Modal wide title={rule.id ? 'Edit rule' : 'New bank rule'} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await saveRule(r as BankRule); onClose(); }, 'Rule saved')}>Save rule</button></>}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label="Rule name" value={r.name} onChange={(v) => setR({ ...r, name: v })} className="sm:col-span-2" />
        <TextField label="Priority" type="number" min={1} value={r.priority} onChange={(v) => setR({ ...r, priority: Number(v) || 1 })} />
        <SelectField label="Applies to" value={r.direction} onChange={(v) => setR({ ...r, direction: v as BankRule['direction'] })} options={[{ value: 'OUT', label: 'Money out' }, { value: 'IN', label: 'Money in' }, { value: 'ANY', label: 'Both' }]} />
        <SelectField label="Match" value={r.match} onChange={(v) => setR({ ...r, match: v as BankRule['match'] })} options={[{ value: 'ALL', label: 'All conditions' }, { value: 'ANY', label: 'Any condition' }]} />
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={!!r.active} onChange={(e) => setR({ ...r, active: e.target.checked })} />Active</label>
      </div>
      <h3 className="mb-2 mt-4 text-sm font-semibold">Conditions</h3>
      <div className="space-y-2">
        {conds.map((c, i) => (
          <div key={i} className="grid grid-cols-[1fr,1fr,1.5fr,auto] gap-2">
            <select className="input" aria-label="Field" value={c.field} onChange={(e) => setCond(i, { field: e.target.value as RuleCondition['field'] })}><option value="description">Description</option><option value="reference">Reference</option><option value="amount">Amount</option></select>
            <select className="input" aria-label="Operator" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as RuleCondition['op'] })}>
              {c.field === 'amount' ? <><option value="equals">equals</option><option value="gt">is more than</option><option value="lt">is less than</option></> : <><option value="contains">contains</option><option value="equals">equals</option><option value="starts">starts with</option></>}
            </select>
            <input className="input" aria-label="Value" value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} />
            <button className="btn-ghost p-2" aria-label="Remove condition" onClick={() => setR({ ...r, conditions: conds.filter((_, j) => j !== i) })}><Icon name="trash" className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button className="btn-ghost mt-2" onClick={() => setR({ ...r, conditions: [...conds, { field: 'description', op: 'contains', value: '' }] })}><Icon name="plus" className="h-4 w-4" />Add condition</button>
      <h3 className="mb-2 mt-4 text-sm font-semibold">Then code it as</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Account"><AccountSelect value={r.accountId} onChange={(v) => setR({ ...r, accountId: v })} /></Field>
        <Field label="VAT"><TaxSelect kind="ANY" date={today()} value={r.taxCode} onChange={(v) => setR({ ...r, taxCode: v })} /></Field>
        <Field label="Contact"><ContactSelect value={r.contactId} onChange={(v) => setR({ ...r, contactId: v || undefined })} /></Field>
        <TextField label="Description" value={r.description} onChange={(v) => setR({ ...r, description: v || undefined })} className="sm:col-span-3" />
      </div>
    </Modal>
  );
}
