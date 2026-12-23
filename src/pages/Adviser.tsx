import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import { addMonths, financialYear, fmtDate, today } from '../lib/dates';
import { fmtMoney } from '../lib/money';
import { balanceSheet, profitAndLoss, trialBalance } from '../ledger/reports';
import { closeYear, setLockDate } from '../services/accounting';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { Card, Loading, PageHeader, ReadOnlyNotice } from '../ui/kit';

export default function Adviser() {
  const { settings, can, confirm, toast } = useApp();
  const { run, busy } = useAction();
  const [lock, setLock] = useState<string | null>(null);
  const t = today();
  const data = useLiveQuery(async () => {
    const s = await db.settings.get('company');
    if (!s) return null;
    const [accounts, lines] = await Promise.all([db.accounts.toArray(), db.lines.toArray()]);
    const cur = financialYear(t, s.fyEndMonth, s.fyEndDay);
    const first = lines.reduce((m, l) => (l.date < m ? l.date : m), t);
    const years: { start: string; end: string; profit: number; closed: boolean }[] = [];
    let fy = financialYear(first, s.fyEndMonth, s.fyEndDay);
    while (fy.end < t) {
      years.push({ ...fy, profit: profitAndLoss(accounts, lines, fy.start, fy.end).netProfit, closed: s.closedYears.includes(fy.end) });
      fy = financialYear(addMonths(fy.end, 1), s.fyEndMonth, s.fyEndDay);
      if (years.length > 20) break;
    }
    const tb = trialBalance(accounts, lines, t);
    const bs = balanceSheet(accounts, lines, t, cur.start);
    const suspense = accounts.find((a) => a.code === '2900');
    const suspenseBal = suspense ? lines.filter((l) => l.accountId === suspense.id).reduce((x, l) => x + l.debit - l.credit, 0) : 0;
    const unreconciled = await db.statementLines.where('reconciled').equals(0).count();
    const drafts = await db.docs.where('status').equals('DRAFT').count();
    return { years, tb, bs, suspenseBal, unreconciled, drafts, cur };
  }, [t]);
  if (!settings || !data) return <Loading />;
  const lockValue = lock ?? settings.lockDate ?? '';
  return (
    <div>
      <PageHeader title="Period lock & year end" subtitle="Protect finished periods and close financial years." />
      {!can('lock') && <ReadOnlyNotice />}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Lock date">
          <p className="mb-3 text-sm text-ink-500">Nothing can be posted, changed or voided on or before the lock date, including by automatic processes. Filed VAT periods are separately locked for VAT-coded transactions.</p>
          <dl className="mb-4 grid grid-cols-2 gap-2 text-sm">
            <dt className="text-ink-500">Current lock date</dt><dd className="font-semibold">{settings.lockDate ? fmtDate(settings.lockDate) : 'None'}</dd>
            <dt className="text-ink-500">VAT locked to</dt><dd className="font-semibold">{settings.vatLockDate ? fmtDate(settings.vatLockDate) : 'None'}</dd>
          </dl>
          {can('lock') && (
            <div className="flex flex-wrap items-end gap-2">
              <div><label className="label" htmlFor="lockdate">Lock up to and including</label><input id="lockdate" type="date" className="input" max={t} value={lockValue} onChange={(e) => setLock(e.target.value)} /></div>
              <button className="btn-primary" disabled={busy || !lockValue || lockValue === settings.lockDate} onClick={() => run(async () => { await setLockDate(lockValue); setLock(null); }, 'Lock date saved')}>Save lock date</button>
              {settings.lockDate && <button className="btn-ghost" disabled={busy} onClick={async () => { if (await confirm('Remove the lock date?', { body: 'All earlier periods become editable again. This is recorded in the audit log.', confirm: 'Remove lock' })) run(async () => { await setLockDate(undefined); setLock(null); }, 'Lock date removed'); }}>Remove lock</button>}
            </div>
          )}
        </Card>
        <Card title="Health check">
          <ul className="space-y-2 text-sm">
            <Check ok={data.tb.balanced} label={`Trial balance: debits ${fmtMoney(data.tb.totalDebit)} = credits ${fmtMoney(data.tb.totalCredit)}`} to="/reports/trial-balance" />
            <Check ok={data.bs.balanced} label={`Balance sheet: assets = liabilities + equity (${fmtMoney(data.bs.totalAssets)})`} to="/reports/balance-sheet" />
            <Check ok={data.suspenseBal === 0} label={`Suspense account balance ${fmtMoney(data.suspenseBal)}`} to="/accounts" />
            <Check ok={data.unreconciled === 0} warn label={`${data.unreconciled} unreconciled bank statement lines`} to="/bank" />
            <Check ok={data.drafts === 0} warn label={`${data.drafts} draft documents not yet approved`} to="/docs/INV?status=DRAFT" />
          </ul>
        </Card>
      </div>
      <Card title="Financial years" className="mt-4" padded={false}>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Year</th><th className="text-right">Net profit</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data.years.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-ink-500">No financial year has ended yet. The current year ends {fmtDate(data.cur.end)}.</td></tr>}
              {data.years.map((y) => (
                <tr key={y.end}>
                  <td>{fmtDate(y.start)} – {fmtDate(y.end)}</td>
                  <td className="num">{fmtMoney(y.profit)}</td>
                  <td>{y.closed ? 'Closed' : 'Open'}</td>
                  <td className="text-right">{!y.closed && can('yearEnd') && <button className="btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={async () => {
                    if (!(await confirm(`Close the year ending ${fmtDate(y.end)}?`, { body: `A closing journal moves ${fmtMoney(y.profit)} of profit into retained earnings and the period is locked. Reports still show the year's profit and loss.`, confirm: 'Close year' }))) return;
                    const r = await run(() => closeYear(y.end));
                    if (r) toast(`Year closed: ${fmtMoney(r.profit)} moved to retained earnings`);
                  }}>Close year</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-3 text-xs text-ink-500">Current financial year: {fmtDate(data.cur.start)} – {fmtDate(data.cur.end)}. Change the year end in Settings.</p>
      </Card>
    </div>
  );
}

function Check({ ok, label, to, warn }: { ok: boolean; label: string; to: string; warn?: boolean }) {
  return (
    <li className="flex items-center gap-2">
      <Icon name={ok ? 'check' : 'alert'} className={`h-4 w-4 ${ok ? 'text-brand-600' : warn ? 'text-amber-600' : 'text-coral-600'}`} />
      <Link className="hover:underline" to={to}>{label}</Link>
    </li>
  );
}
