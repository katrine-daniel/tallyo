import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import type { Budget } from '../db/types';
import { addMonths, endOfMonth, fmtMonth, monthRange, startOfMonth, today } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney, fmtPlain, parseMoney, toInput, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { monthlyByAccount } from '../ledger/reports';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { Empty, Loading, Modal, PageHeader, SelectField, TextField } from '../ui/kit';

export default function Budgets() {
  const budgets = useLiveQuery(() => db.budgets.toArray(), []);
  const accounts = useLiveQuery(() => db.accounts.toArray(), []);
  const { can, confirm } = useApp();
  const { run, busy } = useAction();
  const [selId, setSelId] = useState('');
  const [create, setCreate] = useState(false);
  const sel = budgets?.find((b) => b.id === selId) ?? budgets?.[0];
  const [draft, setDraft] = useState<Budget | null>(null);
  useEffect(() => { setDraft(sel ? structuredClone(sel) : null); }, [sel]);
  const actual = useLiveQuery(async () => {
    if (!sel || !accounts) return undefined;
    const months = monthRange(sel.start, endOfMonth(addMonths(sel.start, 11)));
    const lines = await db.lines.where('date').between(sel.start, endOfMonth(addMonths(sel.start, 11)), true, true).toArray();
    return monthlyByAccount(lines, accounts, months);
  }, [sel, accounts]);
  if (!budgets || !accounts) return <Loading />;
  const months = draft ? monthRange(draft.start, endOfMonth(addMonths(draft.start, 11))) : [];
  const plAccounts = accounts.filter((a) => (a.type === 'REVENUE' || a.type === 'EXPENSE') && !a.archived).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  const value = (accId: string, i: number) => draft?.lines.find((l) => l.accountId === accId)?.months[i] ?? 0;
  const setValue = (accId: string, i: number, p: Pence) => setDraft((d) => {
    if (!d) return d;
    const lines = d.lines.map((l) => ({ ...l, months: [...l.months] }));
    let line = lines.find((l) => l.accountId === accId);
    if (!line) { line = { accountId: accId, months: Array(12).fill(0) }; lines.push(line); }
    line.months[i] = p;
    return { ...d, lines };
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(sel);
  const net = (i: number) => plAccounts.reduce((s, a) => s + (a.type === 'REVENUE' ? 1 : -1) * value(a.id, i), 0);
  const shown = plAccounts.filter((a) => draft?.lines.some((l) => l.accountId === a.id) || (actual?.get(a.id) ?? []).some(Boolean));
  return (
    <div>
      <PageHeader title="Budgets" subtitle="Set monthly targets for income and expense accounts. Budgets never change your ledger."
        actions={<>
          {sel && <Link className="btn-secondary" to={`/reports/budget-vs-actual?budget=${sel.id}&from=${sel.start}&to=${endOfMonth(addMonths(sel.start, 11))}`}><Icon name="chart" className="h-4 w-4" />Budget vs actual</Link>}
          {can('reports') && can('journals') && <button className="btn-primary" onClick={() => setCreate(true)}><Icon name="plus" className="h-4 w-4" />New budget</button>}
        </>} />
      {!sel || !draft ? <div className="card"><Empty icon="target" title="No budgets yet" body="Create a budget, optionally filled from last year's actual figures." /></div> : (
        <>
          <div className="mb-3 flex flex-wrap items-end gap-3">
            {budgets.length > 1 && <SelectField label="Budget" value={sel.id} onChange={setSelId} options={budgets.map((b) => ({ value: b.id, label: b.name }))} />}
            <div className="text-sm text-ink-500">{fmtMonth(draft.start)} to {fmtMonth(months[11])} · budgeted net profit <strong className="text-ink-800 dark:text-ink-100">{fmtMoney(months.reduce((s, _, i) => s + net(i), 0))}</strong></div>
            <div className="ml-auto flex gap-2">
              {can('journals') && <button className="btn-ghost text-coral-600" onClick={async () => { if (await confirm(`Delete budget "${sel.name}"?`, { danger: true, confirm: 'Delete' })) run(async () => { await db.budgets.delete(sel.id); await audit('delete', 'budget', sel.id, sel.name); }, 'Budget deleted'); }}>Delete</button>}
              {dirty && <button className="btn-secondary" onClick={() => setDraft(structuredClone(sel))}>Discard changes</button>}
              {can('journals') && <button className="btn-primary" disabled={!dirty || busy} onClick={() => run(async () => { await db.budgets.put(draft); await audit('update', 'budget', draft.id, draft.name); }, 'Budget saved')}>Save budget</button>}
            </div>
          </div>
          <div className="card overflow-x-auto">
            <table className="tbl min-w-[1200px] text-xs">
              <thead><tr><th className="sticky left-0 bg-white dark:bg-ink-900">Account</th>{months.map((m) => <th key={m} className="text-right">{fmtMonth(m)}</th>)}<th className="text-right">Total</th></tr></thead>
              <tbody>
                {(shown.length ? shown : plAccounts.slice(0, 8)).map((a) => (
                  <tr key={a.id}>
                    <td className="sticky left-0 bg-white font-medium dark:bg-ink-900">{a.code} · {a.name}</td>
                    {months.map((m, i) => {
                      const act = actual?.get(a.id)?.[i] ?? 0;
                      return (
                        <td key={m} className="p-1">
                          <BudgetCell value={value(a.id, i)} onChange={(p) => setValue(a.id, i, p)} label={`${a.name} ${fmtMonth(m)}`} disabled={!can('journals')} />
                          {m <= today() && <div className={`px-1 text-right text-[10px] ${act === 0 ? 'text-ink-400' : 'text-ink-500'}`} title="Actual">act {fmtPlain(act)}</div>}
                        </td>
                      );
                    })}
                    <td className="num font-semibold">{fmtPlain(months.reduce((s, _, i) => s + value(a.id, i), 0))}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="font-semibold"><td className="sticky left-0 bg-white dark:bg-ink-900">Net profit</td>{months.map((m, i) => <td key={m} className="num">{fmtPlain(net(i))}</td>)}<td className="num">{fmtPlain(months.reduce((s, _, i) => s + net(i), 0))}</td></tr></tfoot>
            </table>
          </div>
          <AddAccountRow accounts={plAccounts.filter((a) => !shown.includes(a))} onAdd={(id) => setValue(id, 0, value(id, 0))} />
        </>
      )}
      {create && <CreateBudgetModal onClose={(id) => { setCreate(false); if (id) setSelId(id); }} />}
    </div>
  );
}

function BudgetCell({ value, onChange, label, disabled }: { value: Pence; onChange: (p: Pence) => void; label: string; disabled?: boolean }) {
  const [text, setText] = useState(value ? toInput(value) : '');
  useEffect(() => { setText(value ? toInput(value) : ''); }, [value]);
  return <input aria-label={label} disabled={disabled} className="input px-1.5 py-1 text-right text-xs tabular-nums" value={text} inputMode="decimal" onChange={(e) => setText(e.target.value)} onBlur={() => { const p = parseMoney(text || '0'); if (p !== null) onChange(p); else setText(value ? toInput(value) : ''); }} />;
}

function AddAccountRow({ accounts, onAdd }: { accounts: { id: string; code: string; name: string }[]; onAdd: (id: string) => void }) {
  const [id, setId] = useState('');
  if (!accounts.length) return null;
  return (
    <div className="mt-3 flex items-end gap-2">
      <SelectField label="Add an account row" value={id} onChange={setId} options={[{ value: '', label: 'Choose account…' }, ...accounts.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
      <button className="btn-secondary" disabled={!id} onClick={() => { onAdd(id); setId(''); }}>Add row</button>
    </div>
  );
}

function CreateBudgetModal({ onClose }: { onClose: (id?: string) => void }) {
  const { settings } = useApp();
  const [name, setName] = useState(`Budget ${new Date().getFullYear() + 1}`);
  const [start, setStart] = useState(startOfMonth(addMonths(today(), 1)));
  const [prefill, setPrefill] = useState<'none' | 'actual' | 'actual5'>('actual');
  const { run, busy } = useAction();
  return (
    <Modal title="New budget" onClose={() => onClose()}
      footer={<><button className="btn-secondary" onClick={() => onClose()}>Cancel</button><button className="btn-primary" disabled={busy} onClick={async () => {
        const id = await run(async () => {
          const accounts = await db.accounts.toArray();
          let lines: Budget['lines'] = [];
          if (prefill !== 'none') {
            const prevStart = addMonths(start, -12);
            const months = monthRange(prevStart, endOfMonth(addMonths(prevStart, 11)));
            const ls = await db.lines.where('date').between(prevStart, endOfMonth(addMonths(prevStart, 11)), true, true).toArray();
            const m = monthlyByAccount(ls, accounts, months);
            const factor = prefill === 'actual5' ? 1.05 : 1;
            lines = [...m.entries()].map(([accountId, arr]) => ({ accountId, months: arr.map((v) => Math.round((v * factor) / 100) * 100) }));
          }
          const b: Budget = { id: uid('bud_'), name: name.trim() || 'Budget', start, lines };
          await db.budgets.add(b);
          await audit('create', 'budget', b.id, b.name);
          return b.id;
        }, 'Budget created');
        if (id) onClose(id);
      }}>Create</button></>}>
      <div className="grid gap-4">
        <TextField label="Name" value={name} onChange={setName} />
        <div><label className="label" htmlFor="b-start">First month</label><input id="b-start" type="month" className="input" value={start.slice(0, 7)} onChange={(e) => e.target.value && setStart(`${e.target.value}-01`)} /><p className="mt-1 text-xs text-ink-500">Financial year {settings ? `ends ${settings.fyEndDay}/${settings.fyEndMonth}` : ''}.</p></div>
        <SelectField label="Starting figures" value={prefill} onChange={(v) => setPrefill(v as typeof prefill)} options={[{ value: 'actual', label: 'Same as the previous 12 months' }, { value: 'actual5', label: 'Previous 12 months plus 5%' }, { value: 'none', label: 'Start blank' }]} />
      </div>
    </Modal>
  );
}
