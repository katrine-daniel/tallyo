import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import type { Employee, PayRun } from '../db/types';
import { addDays, addMonths, endOfMonth, fmtDate, fmtMonth, startOfMonth, today } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { calcPayslip, deletePayRun, draftPayRun, payLiability, payRunTotals, postPayRun } from '../services/payroll';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { Badge, DataTable, DemoTag, Empty, Loading, Modal, MoneyField, PageHeader, SelectField, Stat, Tabs, TextField } from '../ui/kit';

export default function Payroll() {
  const { can } = useApp();
  const [tab, setTab] = useState<'runs' | 'employees'>('runs');
  const [emp, setEmp] = useState<Partial<Employee> | null>(null);
  const [newRun, setNewRun] = useState(false);
  const [view, setView] = useState<PayRun | null>(null);
  const [pay, setPay] = useState(false);
  const data = useLiveQuery(async () => {
    const [employees, runs, accounts] = await Promise.all([db.employees.toArray(), db.payRuns.orderBy('periodEnd').reverse().toArray(), db.accounts.where('system').anyOf('NET_WAGES', 'PAYE_LIABILITY', 'PENSION_LIABILITY').toArray()]);
    const owed: Record<string, Pence> = {};
    for (const a of accounts) {
      const ls = await db.lines.where('accountId').equals(a.id).toArray();
      owed[a.system!] = ls.reduce((s, l) => s + l.credit - l.debit, 0);
    }
    return { employees, runs, owed };
  }, []);
  if (!can('payroll')) return <div><PageHeader title="Payroll" /><div className="card"><Empty icon="lock" title="Payroll is restricted" body="Only the Owner and Accountant roles can see pay details. Switch role from the account menu to explore payroll." /></div></div>;
  if (!data) return <Loading />;
  const active = data.employees.filter((e) => e.active);
  return (
    <div>
      <PageHeader title={<span className="flex items-center gap-2">Payroll <DemoTag /></span>}
        subtitle="Simplified PAYE, NI and pension on a monthly basis with illustrative thresholds. Not for paying real people and nothing is sent to HMRC."
        actions={<>
          <button className="btn-secondary" onClick={() => setPay(true)}><Icon name="bank" className="h-4 w-4" />Pay liabilities</button>
          <button className="btn-primary" onClick={() => setNewRun(true)}><Icon name="plus" className="h-4 w-4" />New pay run</button>
        </>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Net wages owed" value={fmtMoney(data.owed.NET_WAGES ?? 0)} />
        <Stat label="Owed to HMRC (PAYE/NI)" value={fmtMoney(data.owed.PAYE_LIABILITY ?? 0)} />
        <Stat label="Owed to pension" value={fmtMoney(data.owed.PENSION_LIABILITY ?? 0)} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'runs', label: 'Pay runs', count: data.runs.length }, { value: 'employees', label: 'Employees', count: active.length }]} />
      <div className="card">
        {tab === 'runs' ? (
          <DataTable rows={data.runs} rowKey={(r) => r.id} onRowClick={setView}
            empty={<Empty icon="wallet" title="No pay runs" body="Create a pay run for a month to calculate payslips." />}
            columns={[
              { key: 'p', header: 'Period', render: (r) => fmtMonth(r.periodStart) },
              { key: 'd', header: 'Pay date', hideSm: true, render: (r) => fmtDate(r.payDate) },
              { key: 'n', header: 'Employees', hideSm: true, align: 'right', render: (r) => r.lines.length },
              { key: 'g', header: 'Gross', align: 'right', render: (r) => fmtMoney(payRunTotals(r.lines).gross) },
              { key: 'net', header: 'Net pay', align: 'right', render: (r) => fmtMoney(payRunTotals(r.lines).net) },
              { key: 's', header: 'Status', render: (r) => <Badge status={r.status === 'POSTED' ? 'PAID' : 'DRAFT'} label={r.status === 'POSTED' ? 'Posted' : 'Draft'} /> },
            ]} />
        ) : (
          <DataTable rows={data.employees} rowKey={(e) => e.id} onRowClick={(e) => setEmp(e)} search={(e) => e.name}
            empty={<Empty icon="users" title="No employees" action={<button className="btn-primary" onClick={() => setEmp({ taxCode: '1257L', pensionBp: 500, employerPensionBp: 300, active: true, startDate: today() })}>Add employee</button>} />}
            columns={[
              { key: 'n', header: 'Name', render: (e) => <div><div className="font-medium">{e.name}</div><div className="text-xs text-ink-500">{e.role}</div></div> },
              { key: 't', header: 'Tax code', hideSm: true, render: (e) => e.taxCode },
              { key: 'ni', header: 'NI number', hideSm: true, render: (e) => <span className="font-mono text-xs">{e.niNumber}</span> },
              { key: 's', header: 'Salary', align: 'right', render: (e) => fmtMoney(e.annualSalary) },
              { key: 'm', header: 'Monthly net (est.)', align: 'right', hideSm: true, render: (e) => fmtMoney(calcPayslip(e).net) },
              { key: 'a', header: 'Status', render: (e) => (e.active ? 'Active' : 'Left') },
            ]} />
        )}
      </div>
      {tab === 'employees' && data.employees.length > 0 && <button className="btn-secondary mt-3" onClick={() => setEmp({ taxCode: '1257L', pensionBp: 500, employerPensionBp: 300, active: true, startDate: today() })}><Icon name="plus" className="h-4 w-4" />Add employee</button>}
      {emp && <EmployeeModal e={emp} onClose={() => setEmp(null)} />}
      {newRun && <NewRunModal runs={data.runs} onClose={() => setNewRun(false)} />}
      {view && <RunModal run={data.runs.find((r) => r.id === view.id) ?? view} employees={data.employees} onClose={() => setView(null)} />}
      {pay && <PayModal owed={data.owed} onClose={() => setPay(false)} />}
    </div>
  );
}

function EmployeeModal({ e, onClose }: { e: Partial<Employee>; onClose: () => void }) {
  const [f, setF] = useState(e);
  const { run, busy } = useAction();
  const up = (x: Partial<Employee>) => setF((v) => ({ ...v, ...x }));
  return (
    <Modal title={e.id ? 'Edit employee' : 'New employee'} onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => {
        if (!f.name?.trim()) throw new Error('Enter a name');
        if (!(f.annualSalary && f.annualSalary > 0)) throw new Error('Enter an annual salary');
        const saved: Employee = { id: f.id ?? uid('emp_'), name: f.name.trim(), niNumber: (f.niNumber ?? '').toUpperCase(), taxCode: (f.taxCode ?? '1257L').toUpperCase(), annualSalary: f.annualSalary, pensionBp: f.pensionBp ?? 0, employerPensionBp: f.employerPensionBp ?? 0, startDate: f.startDate ?? today(), active: f.active ?? true, role: f.role };
        await db.employees.put(saved);
        await audit(e.id ? 'update' : 'create', 'employee', saved.id, saved.name);
        onClose();
      }, 'Employee saved')}>Save</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Full name" required value={f.name} onChange={(v) => up({ name: v })} />
        <TextField label="Job title" value={f.role} onChange={(v) => up({ role: v })} />
        <TextField label="NI number" value={f.niNumber} onChange={(v) => up({ niNumber: v })} hint="Use a fictional value, e.g. QQ123456C." />
        <TextField label="Tax code" value={f.taxCode} onChange={(v) => up({ taxCode: v })} />
        <MoneyField label="Annual salary" value={f.annualSalary} onChange={(v) => up({ annualSalary: v ?? 0 })} />
        <TextField label="Start date" type="date" value={f.startDate} onChange={(v) => up({ startDate: v })} />
        <TextField label="Employee pension (%)" type="number" step="0.5" value={(f.pensionBp ?? 0) / 100} onChange={(v) => up({ pensionBp: Math.round(Number(v) * 100) })} />
        <TextField label="Employer pension (%)" type="number" step="0.5" value={(f.employerPensionBp ?? 0) / 100} onChange={(v) => up({ employerPensionBp: Math.round(Number(v) * 100) })} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active ?? true} onChange={(ev) => up({ active: ev.target.checked })} />Currently employed</label>
      </div>
    </Modal>
  );
}

function NewRunModal({ runs, onClose }: { runs: PayRun[]; onClose: () => void }) {
  const last = runs[0]?.periodEnd;
  const firstMonth = last ? startOfMonth(addDays(last, 1)) : startOfMonth(today());
  const [month, setMonth] = useState(firstMonth.slice(0, 7));
  const [payDate, setPayDate] = useState(addDays(endOfMonth(firstMonth), -2));
  const { run, busy } = useAction();
  return (
    <Modal title="New pay run" onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { const s = `${month}-01`; await draftPayRun(s, endOfMonth(s), payDate); onClose(); }, 'Draft pay run created')}>Calculate</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label className="label" htmlFor="pr-m">Pay period</label><input id="pr-m" type="month" className="input" value={month} onChange={(e) => { if (!e.target.value) return; setMonth(e.target.value); setPayDate(addDays(endOfMonth(`${e.target.value}-01`), -2)); }} /></div>
        <TextField label="Pay date" type="date" value={payDate} onChange={setPayDate} />
      </div>
      <p className="mt-3 text-xs text-ink-500">Next suggested period: {fmtMonth(firstMonth)}{last ? ` (last run ended ${fmtDate(last)})` : ''}. Months before {fmtMonth(addMonths(firstMonth, 0))} already have runs.</p>
    </Modal>
  );
}

function RunModal({ run: pr, employees, onClose }: { run: PayRun; employees: Employee[]; onClose: () => void }) {
  const { confirm } = useApp();
  const { run, busy } = useAction();
  const t = payRunTotals(pr.lines);
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? 'Former employee';
  return (
    <Modal wide title={`Pay run ${fmtMonth(pr.periodStart)}`} onClose={onClose}
      footer={<>
        <button className="btn-ghost mr-auto text-coral-600" disabled={busy} onClick={async () => { if (await confirm(pr.status === 'POSTED' ? 'Reverse and delete this pay run?' : 'Delete this draft pay run?', { danger: true, body: pr.status === 'POSTED' ? 'A reversing journal is posted; the original stays in the audit trail.' : undefined, confirm: 'Delete' })) { await run(() => deletePayRun(pr.id), 'Pay run removed'); onClose(); } }}>{pr.status === 'POSTED' ? 'Reverse' : 'Delete'}</button>
        <button className="btn-secondary" onClick={onClose}>Close</button>
        {pr.status === 'DRAFT' && <button className="btn-primary" disabled={busy} onClick={() => run(async () => { await postPayRun(pr.id); }, 'Pay run posted to the ledger')}>Approve and post</button>}
      </>}>
      <p className="mb-3 text-sm text-ink-500">{fmtDate(pr.periodStart)} – {fmtDate(pr.periodEnd)} · pay date {fmtDate(pr.payDate)}{pr.journalId && <> · <Link className="link" to={`/journals/${pr.journalId}`} onClick={onClose}>view journal</Link></>}</p>
      <div className="table-wrap">
        <table className="tbl text-xs">
          <thead><tr><th>Employee</th><th className="text-right">Gross</th><th className="text-right">PAYE</th><th className="text-right">Employee NI</th><th className="text-right">Pension</th><th className="text-right">Net pay</th><th className="text-right">Employer NI</th><th className="text-right">Employer pension</th></tr></thead>
          <tbody>{pr.lines.map((l) => <tr key={l.employeeId}><td>{name(l.employeeId)}</td><td className="num">{fmtMoney(l.gross)}</td><td className="num">{fmtMoney(l.paye)}</td><td className="num">{fmtMoney(l.eeNI)}</td><td className="num">{fmtMoney(l.eePension)}</td><td className="num font-semibold">{fmtMoney(l.net)}</td><td className="num">{fmtMoney(l.erNI)}</td><td className="num">{fmtMoney(l.erPension)}</td></tr>)}</tbody>
          <tfoot><tr className="font-semibold"><td>Total</td><td className="num">{fmtMoney(t.gross)}</td><td className="num">{fmtMoney(t.paye)}</td><td className="num">{fmtMoney(t.eeNI)}</td><td className="num">{fmtMoney(t.eePension)}</td><td className="num">{fmtMoney(t.net)}</td><td className="num">{fmtMoney(t.erNI)}</td><td className="num">{fmtMoney(t.erPension)}</td></tr></tfoot>
        </table>
      </div>
      <p className="mt-3 text-xs text-ink-500">Total cost to employer {fmtMoney(t.gross + t.erNI + t.erPension)}. Calculated with simplified demo thresholds.</p>
    </Modal>
  );
}

function PayModal({ owed, onClose }: { owed: Record<string, Pence>; onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [kind, setKind] = useState<'NET_WAGES' | 'PAYE_LIABILITY' | 'PENSION_LIABILITY'>('NET_WAGES');
  const [amount, setAmount] = useState<Pence | null>(owed.NET_WAGES ?? 0);
  const [bank, setBank] = useState('');
  const [date, setDate] = useState(today());
  const { run, busy } = useAction();
  const bankId = bank || banks?.[0]?.id || '';
  return (
    <Modal title="Pay a payroll liability" onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !amount || !bankId} onClick={() => run(async () => { await payLiability(kind, bankId, amount ?? 0, date); onClose(); }, 'Payment recorded')}>Record payment</button></>}>
      <p className="mb-3 text-sm text-ink-500">Records a bank payment against the liability. No money is sent anywhere.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Liability" value={kind} onChange={(v) => { const k = v as typeof kind; setKind(k); setAmount(owed[k] ?? 0); }} options={[{ value: 'NET_WAGES', label: 'Net wages to employees' }, { value: 'PAYE_LIABILITY', label: 'PAYE and NI to HMRC' }, { value: 'PENSION_LIABILITY', label: 'Pension provider' }]} />
        <MoneyField label="Amount" value={amount} onChange={setAmount} hint={`Currently owed ${fmtMoney(owed[kind] ?? 0)}`} />
        <SelectField label="Pay from" value={bankId} onChange={setBank} options={(banks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
        <TextField label="Date" type="date" value={date} onChange={setDate} />
      </div>
    </Modal>
  );
}
