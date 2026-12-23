import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import type { Account, AccountSubtype, AccountType } from '../db/types';
import { financialYear, today } from '../lib/dates';
import { fmtMoney } from '../lib/money';
import { audit } from '../ledger/audit';
import { SUBTYPE_LABEL, typeOfSubtype } from '../ledger/coa';
import { toCsv } from '../services/bank';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { DataTable, Empty, Modal, PageHeader, SelectField, Tabs, TaxSelect, TextField, Field, downloadText } from '../ui/kit';

const TABS: { value: AccountType | 'ALL' | 'ARCHIVED'; label: string }[] = [
  { value: 'ALL', label: 'All' }, { value: 'ASSET', label: 'Assets' }, { value: 'LIABILITY', label: 'Liabilities' }, { value: 'EQUITY', label: 'Equity' },
  { value: 'REVENUE', label: 'Income' }, { value: 'EXPENSE', label: 'Expenses' }, { value: 'ARCHIVED', label: 'Archived' },
];

export default function Accounts() {
  const { can, settings } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('ALL');
  const [edit, setEdit] = useState<Partial<Account> | null>(null);
  const t = today();
  const fy = settings ? financialYear(t, settings.fyEndMonth, settings.fyEndDay) : { start: t, end: t };
  const data = useLiveQuery(async () => {
    const accounts = await db.accounts.toArray();
    const lines = await db.lines.toArray();
    const bal = new Map<string, number>();
    const used = new Set<string>();
    for (const l of lines) {
      used.add(l.accountId);
      const a = accounts.find((x) => x.id === l.accountId);
      if (!a) continue;
      const pl = a.type === 'REVENUE' || a.type === 'EXPENSE';
      if (pl && (l.date < fy.start || l.isClosing)) continue;
      bal.set(l.accountId, (bal.get(l.accountId) ?? 0) + l.debit - l.credit);
    }
    return { accounts: accounts.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })), bal, used };
  }, [fy.start]);
  const rows = data?.accounts.filter((a) => (tab === 'ARCHIVED' ? a.archived : !a.archived && (tab === 'ALL' || a.type === tab)));
  const natural = (a: Account, net: number) => (a.type === 'ASSET' || a.type === 'EXPENSE' ? net : -net);
  return (
    <div>
      <PageHeader title="Chart of accounts" subtitle="Balance sheet accounts show the balance to date; income and expense accounts show this financial year."
        actions={<>
          {data && <button className="btn-secondary" onClick={() => downloadText('chart-of-accounts.csv', toCsv(['code', 'name', 'type', 'subtype', 'taxCode', 'archived'], data.accounts.map((a) => [a.code, a.name, a.type, a.subtype, a.defaultTaxCode ?? '', a.archived ? 'yes' : ''])))}><Icon name="download" className="h-4 w-4" />CSV</button>}
          {can('settings') && <button className="btn-primary" onClick={() => setEdit({ subtype: 'OVERHEADS', defaultTaxCode: 'S20P' })}><Icon name="plus" className="h-4 w-4" />Add account</button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={TABS.map((x) => ({ ...x }))} />
      <div className="card">
        <DataTable rows={rows} rowKey={(a) => a.id} search={(a) => `${a.code} ${a.name}`} pageSize={200} onRowClick={can('settings') ? (a) => setEdit(a) : undefined}
          empty={<Empty icon="layers" title="No accounts here" />}
          columns={[
            { key: 'c', header: 'Code', sort: (a) => a.code, render: (a) => <span className="font-mono text-xs">{a.code}</span> },
            { key: 'n', header: 'Name', sort: (a) => a.name, render: (a) => <div><div className="font-medium">{a.name}{a.system && <span className="ml-2 rounded bg-ink-100 px-1.5 text-[10px] font-semibold uppercase text-ink-500 dark:bg-ink-800">System</span>}</div>{a.description && <div className="text-xs text-ink-500">{a.description}</div>}</div> },
            { key: 's', header: 'Type', hideSm: true, render: (a) => SUBTYPE_LABEL[a.subtype] },
            { key: 'tx', header: 'VAT', hideSm: true, render: (a) => a.defaultTaxCode ?? '' },
            { key: 'b', header: 'Balance', align: 'right', sort: (a) => natural(a, data?.bal.get(a.id) ?? 0), render: (a) => <Link className="hover:underline" onClick={(e) => e.stopPropagation()} to={`/reports/general-ledger?account=${a.id}&from=${fy.start}&to=${t}`}>{fmtMoney(natural(a, data?.bal.get(a.id) ?? 0))}</Link> },
          ]} />
      </div>
      {edit && data && <AccountModal acc={edit} all={data.accounts} balance={edit.id ? data.bal.get(edit.id) ?? 0 : 0} used={!!edit.id && data.used.has(edit.id)} onClose={() => setEdit(null)} />}
    </div>
  );
}

function AccountModal({ acc, all, balance, used, onClose }: { acc: Partial<Account>; all: Account[]; balance: number; used: boolean; onClose: () => void }) {
  const [f, setF] = useState(acc);
  const { run, busy } = useAction();
  const isNew = !acc.id;
  const up = (x: Partial<Account>) => setF((v) => ({ ...v, ...x }));
  const kind = typeOfSubtype(f.subtype ?? 'OVERHEADS') === 'REVENUE' ? 'SALES' : typeOfSubtype(f.subtype ?? 'OVERHEADS') === 'EXPENSE' ? 'PURCHASE' : 'ANY';
  const save = (archived?: boolean) => run(async () => {
    const code = (f.code ?? '').trim();
    if (!/^[A-Za-z0-9]{1,10}$/.test(code)) throw new Error('Code must be 1 to 10 letters or numbers');
    if (all.some((a) => a.code === code && a.id !== acc.id)) throw new Error(`Code ${code} is already used`);
    if (!f.name?.trim()) throw new Error('Enter a name');
    if (archived && acc.system) throw new Error('System accounts are used by Tallyo and cannot be archived');
    if (archived && balance !== 0) throw new Error('Only accounts with a zero balance can be archived');
    const subtype = f.subtype as AccountSubtype;
    if (!isNew && used && acc.subtype && typeOfSubtype(acc.subtype) !== typeOfSubtype(subtype)) throw new Error('This account has transactions, so it cannot move to a different account type');
    const saved: Account = { ...(acc as Account), ...f, id: acc.id ?? `acc_${code}_${Date.now().toString(36)}`, code, name: f.name.trim(), subtype, type: typeOfSubtype(subtype), archived: archived ?? f.archived };
    await db.accounts.put(saved);
    await audit(isNew ? 'create' : archived !== undefined ? (archived ? 'archive' : 'restore') : 'update', 'account', saved.id, `${saved.code} ${saved.name}`);
    onClose();
  }, 'Account saved');
  return (
    <Modal title={isNew ? 'Add account' : `Edit ${acc.code} · ${acc.name}`} onClose={onClose}
      footer={<>
        {!isNew && !acc.system && (acc.archived ? <button className="btn-ghost mr-auto" onClick={() => save(false)}>Restore</button> : <button className="btn-ghost mr-auto text-coral-600" onClick={() => save(true)}>Archive</button>)}
        <button className="btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={busy} onClick={() => save()}>Save</button>
      </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Code" required value={f.code} onChange={(v) => up({ code: v })} disabled={!!acc.system} />
        <SelectField label="Account type" value={f.subtype} onChange={(v) => up({ subtype: v as AccountSubtype })} options={(Object.keys(SUBTYPE_LABEL) as AccountSubtype[]).filter((s) => s !== 'BANK' || acc.subtype === 'BANK').map((s) => ({ value: s, label: SUBTYPE_LABEL[s] }))} />
        <TextField label="Name" required value={f.name} onChange={(v) => up({ name: v })} className="sm:col-span-2" />
        <TextField label="Description" value={f.description} onChange={(v) => up({ description: v })} className="sm:col-span-2" />
        <Field label="Default VAT code"><TaxSelect kind={kind} date={today()} value={f.defaultTaxCode ?? 'NOVAT'} onChange={(v) => up({ defaultTaxCode: v })} /></Field>
      </div>
      {acc.system && <p className="mt-3 text-xs text-ink-500">This is a system account used by automatic postings. You can rename it but not archive it.</p>}
      {f.subtype === 'BANK' && isNew && <p className="mt-3 text-xs text-ink-500">Add bank accounts from the Bank accounts page so they get statements and reconciliation.</p>}
    </Modal>
  );
}
