import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import { addDays, addMonths, financialYear, fmtDate, fmtMonth, monthRange, startOfMonth, today } from '../lib/dates';
import { fmtMoney } from '../lib/money';
import { profitAndLoss } from '../ledger/reports';
import { vatPeriods } from '../services/accounting';
import { bankSummary } from '../services/bank';
import { computeOutstanding, dueOf } from '../state/hooks';
import { useApp } from '../state/app';
import { STEPS } from './Setup';
import { InOutChart, HBar } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { Card, DemoTag, Empty, Loading, Money, PageHeader, Stat } from '../ui/kit';

export default function Dashboard() {
  const { settings, session, can } = useApp();
  const t = today();
  const data = useLiveQuery(async () => {
    const s = await db.settings.get('company');
    if (!s) return null;
    const [accounts, banks, docs, contacts] = await Promise.all([db.accounts.toArray(), db.bankAccounts.toArray(), db.docs.toArray(), db.contacts.toArray()]);
    const fy = financialYear(t, s.fyEndMonth, s.fyEndDay);
    const lines = await db.lines.where('date').between(addMonths(startOfMonth(t), -11), t, true, true).toArray();
    const fyLines = await db.lines.where('date').between(fy.start, t, true, true).toArray();
    const out = await computeOutstanding();
    const bankInfo = await Promise.all(banks.map(async (b) => ({ b, s: await bankSummary(b.id) })));
    const bankIds = new Set(banks.map((b) => b.id));
    const months = monthRange(addMonths(startOfMonth(t), -5), t);
    const flow = months.map((m) => {
      const ls = lines.filter((l) => bankIds.has(l.accountId) && l.date.startsWith(m.slice(0, 7)));
      return { label: fmtMonth(m).slice(0, 3), in: ls.reduce((a, l) => a + l.debit, 0), out: ls.reduce((a, l) => a + l.credit, 0) };
    });
    const invs = docs.filter((d) => d.kind === 'INV' && d.journalId && d.status !== 'VOIDED');
    const bills = docs.filter((d) => d.kind === 'BILL' && d.journalId && d.status !== 'VOIDED');
    const base = (d: typeof docs[number]) => out.get(d.id)?.base ?? 0;
    const overdueInv = invs.filter((d) => d.dueDate! < t && dueOf(d, out) > 0);
    const owedToUs = invs.reduce((a, d) => a + base(d), 0);
    const billsDueSoon = bills.filter((d) => dueOf(d, out) > 0 && d.dueDate! <= addDays(t, 14));
    const owedByUs = bills.reduce((a, d) => a + base(d), 0);
    const pl = profitAndLoss(accounts, fyLines, fy.start, t);
    const plMonth = profitAndLoss(accounts, fyLines.filter((l) => l.date >= startOfMonth(t)), startOfMonth(t), t);
    const drafts = docs.filter((d) => (d.kind === 'INV' || d.kind === 'BILL') && (d.status === 'DRAFT' || d.status === 'SUBMITTED')).length;
    const periods = await vatPeriods();
    const vatDue = periods.find((p) => !p.ret && p.end < t);
    const cname = new Map(contacts.map((c) => [c.id, c.name]));
    return { fy, bankInfo, flow, overdueInv, owedToUs, billsDueSoon, owedByUs, pl, plMonth, drafts, vatDue, cname, out };
  }, [t]);

  if (data === undefined) return <Loading label="Crunching your numbers" />;
  if (data === null) return <Empty title="No company data" />;
  const setupLeft = settings && !settings.isDemo ? STEPS.filter((s) => !settings.setup[s.key]) : [];
  const unreconciled = data.bankInfo.reduce((a, x) => a + x.s.unreconciledCount, 0);
  const firstName = session.userName.split(' ')[0];

  return (
    <div>
      <PageHeader title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${firstName}`} subtitle={<>{settings?.name} · financial year {fmtDate(data.fy.start)} to {fmtDate(data.fy.end)}</>}
        actions={can('sales') ? <><Link to="/docs/INV/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />New invoice</Link>{can('purchases') && <Link to="/docs/BILL/new" className="btn-secondary">New bill</Link>}</> : undefined} />

      {setupLeft.length > 0 && (
        <div className="card mb-5 flex flex-col gap-3 border-brand-300 bg-brand-50/60 p-4 dark:border-brand-800 dark:bg-brand-900/20 sm:flex-row sm:items-center">
          <div className="flex-1"><b>Finish setting up.</b> <span className="text-sm text-ink-600 dark:text-ink-300">{setupLeft.length} step(s) left: {setupLeft.map((s) => s.title).join(', ')}.</span></div>
          <Link to="/setup" className="btn-primary">Continue setup</Link>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Profit this year" value={fmtMoney(data.pl.netProfit)} tone={data.pl.netProfit >= 0 ? 'good' : 'bad'} sub={`This month ${fmtMoney(data.plMonth.netProfit)}`} to="/reports/profit-and-loss" />
        <Stat label="Owed to you" value={fmtMoney(data.owedToUs)} sub={`${data.overdueInv.length} overdue invoice(s)`} tone={data.overdueInv.length ? 'bad' : 'default'} to="/reports/aged-receivables" />
        <Stat label="You owe" value={fmtMoney(data.owedByUs)} sub={`${data.billsDueSoon.length} bill(s) due in 14 days`} to="/reports/aged-payables" />
        <Stat label="Cash in bank" value={fmtMoney(data.bankInfo.reduce((a, x) => a + x.s.ledgerBalance, 0))} sub={`${unreconciled} item(s) to reconcile`} to="/bank" />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Card title="Bank accounts" className="lg:col-span-1" actions={<Link to="/bank" className="link text-xs">All accounts</Link>}>
          {data.bankInfo.length === 0 ? <Empty icon="bank" title="No bank accounts" body="Add one in settings." /> : (
            <ul className="space-y-4">
              {data.bankInfo.map(({ b, s }) => (
                <li key={b.id}>
                  <div className="flex items-start justify-between gap-2">
                    <div><Link to={`/bank/${b.id}`} className="font-semibold hover:underline">{b.name}</Link><div className="text-xs text-ink-500">{b.feed === 'DEMO' ? <DemoTag what="Demo feed" /> : 'Manual / CSV'}</div></div>
                    <div className="text-right"><Money p={s.ledgerBalance} className="font-semibold" /><div className="text-xs text-ink-500">Statement {fmtMoney(s.statementBalance)}</div></div>
                  </div>
                  {s.unreconciledCount > 0 && <Link to={`/bank/${b.id}`} className="mt-2 inline-flex items-center gap-1 rounded-lg bg-coral-400/15 px-2.5 py-1 text-xs font-semibold text-coral-600 hover:bg-coral-400/25">Reconcile {s.unreconciledCount} item(s)<Icon name="arrowRight" className="h-3 w-3" /></Link>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Cash flow, last 6 months" className="lg:col-span-2"><InOutChart data={data.flow} /></Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Card title="Overdue invoices" actions={<Link to="/docs/INV?tab=overdue" className="link text-xs">View all</Link>} padded={false}>
          {data.overdueInv.length === 0 ? <Empty icon="check" title="Nothing overdue" body="Every customer is up to date." /> : (
            <ul className="divide-y divide-ink-100 dark:divide-ink-800">
              {data.overdueInv.sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1)).slice(0, 6).map((d) => (
                <li key={d.id}><Link to={`/docs/INV/${d.id}`} className="flex items-center justify-between px-4 py-2.5 text-sm hover:bg-ink-50 dark:hover:bg-ink-800/40">
                  <span className="min-w-0"><span className="block truncate font-medium">{data.cname.get(d.contactId)}</span><span className="text-xs text-coral-600">{d.number} · due {fmtDate(d.dueDate)}</span></span>
                  <Money p={dueOf(d, data.out)} currency={d.currency} className="font-semibold" />
                </Link></li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Bills to pay" actions={<Link to="/docs/BILL?tab=APPROVED" className="link text-xs">View all</Link>} padded={false}>
          {data.billsDueSoon.length === 0 ? <Empty icon="check" title="No bills due soon" /> : (
            <ul className="divide-y divide-ink-100 dark:divide-ink-800">
              {data.billsDueSoon.sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1)).slice(0, 6).map((d) => (
                <li key={d.id}><Link to={`/docs/BILL/${d.id}`} className="flex items-center justify-between px-4 py-2.5 text-sm hover:bg-ink-50 dark:hover:bg-ink-800/40">
                  <span className="min-w-0"><span className="block truncate font-medium">{data.cname.get(d.contactId)}</span><span className={`text-xs ${d.dueDate! < t ? 'text-coral-600' : 'text-ink-500'}`}>{d.number} · due {fmtDate(d.dueDate)}</span></span>
                  <Money p={dueOf(d, data.out)} className="font-semibold" />
                </Link></li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="To do">
          <ul className="space-y-3 text-sm">
            <Todo show={unreconciled > 0} to="/bank" text={`${unreconciled} bank statement line(s) to reconcile`} />
            <Todo show={data.drafts > 0} to="/docs/INV?tab=DRAFT" text={`${data.drafts} draft invoice(s) or bill(s) to approve`} />
            <Todo show={!!data.vatDue} to="/vat" text={data.vatDue ? `VAT return for period ending ${fmtDate(data.vatDue.end)} is due ${fmtDate(data.vatDue.due)}` : ''} />
            <Todo show={data.overdueInv.length > 0} to="/docs/INV?tab=overdue" text={`Chase ${data.overdueInv.length} overdue invoice(s)`} />
            {unreconciled === 0 && data.drafts === 0 && !data.vatDue && data.overdueInv.length === 0 && <li className="text-ink-500">All caught up.</li>}
          </ul>
          <div className="mt-5">
            <div className="mb-1 flex justify-between text-xs text-ink-500"><span>Income vs expenses this year</span></div>
            <div className="space-y-2 text-xs">
              <div><div className="flex justify-between"><span>Income</span><span>{fmtMoney(data.pl.income.total + data.pl.otherIncome.total)}</span></div><HBar value={data.pl.income.total + data.pl.otherIncome.total} max={Math.max(data.pl.income.total + data.pl.otherIncome.total, data.pl.cos.total + data.pl.overheads.total)} /></div>
              <div><div className="flex justify-between"><span>Expenses</span><span>{fmtMoney(data.pl.cos.total + data.pl.overheads.total)}</span></div><HBar tone="coral" value={data.pl.cos.total + data.pl.overheads.total} max={Math.max(data.pl.income.total + data.pl.otherIncome.total, data.pl.cos.total + data.pl.overheads.total)} /></div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

function Todo({ show, to, text }: { show: boolean; to: string; text: string }) {
  if (!show) return null;
  return <li><Link to={to} className="flex items-start gap-2 hover:text-brand-700"><span className="mt-0.5 text-coral-500"><Icon name="alert" className="h-4 w-4" /></span>{text}</Link></li>;
}
