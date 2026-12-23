import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney, fmtPlain } from '../lib/money';
import { computeVatReturn, fileVatReturn, vatPeriods, type VatPeriod } from '../services/accounting';
import { postBankTransaction } from '../services/bank';
import { useAction, useApp } from '../state/app';
import { useAccounts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { Badge, DataTable, DemoTag, Empty, Loading, Modal, PageHeader, SelectField, TextField } from '../ui/kit';

const BOX_LABEL: Record<string, string> = {
  1: 'VAT due on sales and other outputs',
  2: 'VAT due on acquisitions from other EU member states',
  3: 'Total VAT due (box 1 + box 2)',
  4: 'VAT reclaimed on purchases and other inputs',
  5: 'Net VAT to pay to HMRC or reclaim',
  6: 'Total value of sales and outputs, excluding VAT',
  7: 'Total value of purchases and inputs, excluding VAT',
  8: 'Total value of supplies of goods to EU member states',
  9: 'Total value of acquisitions of goods from EU member states',
};

const payDesc = (p: VatPeriod) => `VAT return ${p.start} to ${p.end}`;

export default function Vat() {
  const { settings, can } = useApp();
  const periods = useLiveQuery(() => vatPeriods(), [settings?.vatPeriodMonths, settings?.vatFirstPeriodStart, settings?.vatRegistered]);
  const vatPaid = useLiveQuery(async () => {
    const vat = await db.accounts.where('system').equals('VAT').first();
    if (!vat) return new Set<string>();
    const lines = await db.lines.where('accountId').equals(vat.id).toArray();
    return new Set(lines.filter((l) => l.description?.startsWith('VAT return ')).map((l) => l.description!));
  }, []);
  const [sel, setSel] = useState<VatPeriod | null>(null);
  if (!settings) return <Loading />;
  if (!settings.vatRegistered) {
    return (
      <div>
        <PageHeader title="VAT returns" />
        <div className="card"><Empty icon="percent" title="This company is not VAT registered" body="Turn on VAT registration in settings to prepare returns." action={can('settings') && <Link className="btn-primary" to="/settings?tab=vat">VAT settings</Link>} /></div>
      </div>
    );
  }
  const t = today();
  return (
    <div>
      <PageHeader title={<span className="flex items-center gap-2">VAT returns <DemoTag what="Demo HMRC" /></span>}
        subtitle={<>VAT number {settings.vatNumber ?? 'not set'} · {settings.vatPeriodMonths === 3 ? 'Quarterly' : settings.vatPeriodMonths === 1 ? 'Monthly' : 'Annual'} returns · {settings.vatScheme === 'STANDARD' ? 'Standard (accrual) scheme' : `${settings.vatScheme === 'CASH' ? 'Cash' : 'Flat rate'} scheme recorded; figures are calculated on the accrual basis`}</>} />
      <p className="mb-4 max-w-3xl text-sm text-ink-500">Filing is simulated: nothing is sent to HMRC. Filing a return locks VAT-coded transactions in that period so the figures cannot change.</p>
      <div className="card">
        <DataTable rows={periods} rowKey={(p) => p.end} onRowClick={(p) => setSel(p)}
          empty={<Empty icon="percent" title="No VAT periods yet" body="Periods start from your first VAT period date in settings." />}
          columns={[
            { key: 'p', header: 'Period', render: (p) => `${fmtDate(p.start)} – ${fmtDate(p.end)}` },
            { key: 'due', header: 'Due', hideSm: true, render: (p) => fmtDate(p.due) },
            { key: 's', header: 'Status', render: (p) => p.ret?.status === 'FILED' ? <span className="flex flex-wrap gap-1"><Badge status="FILED" label="Filed" />{vatPaid?.has(payDesc(p)) && <Badge status="PAID" label="Settled" />}</span> : p.end >= t ? <Badge status="DRAFT" label="Open period" /> : p.due < t ? <Badge status="OVERDUE" label="Overdue" /> : <Badge status="SUBMITTED" label="Ready to file" /> },
            { key: 'b5', header: 'Box 5', align: 'right', render: (p) => (p.ret ? fmtMoney(p.ret.boxes[5]) : <span className="text-ink-400">–</span>) },
          ]} />
      </div>
      {sel && <ReturnModal period={sel} paid={!!vatPaid?.has(payDesc(sel))} onClose={() => setSel(null)} />}
    </div>
  );
}

function ReturnModal({ period, paid, onClose }: { period: VatPeriod; paid: boolean; onClose: () => void }) {
  const { can, toast, confirm } = useApp();
  const { run, busy } = useAction();
  const calc = useLiveQuery(() => computeVatReturn(period.start, period.end), [period.start, period.end]);
  const journals = useLiveQuery(async () => (calc ? new Map((await db.journals.where('id').anyOf([...new Set(calc.included.map((l) => l.journalId))]).toArray()).map((j) => [j.id, j])) : undefined), [calc]);
  const accounts = useAccounts();
  const [showTx, setShowTx] = useState(false);
  const [pay, setPay] = useState(false);
  const ret = period.ret;
  const filed = ret?.status === 'FILED';
  const boxes = filed ? ret.boxes : calc?.boxes;
  const changed = filed && calc && Object.keys(ret.boxes).some((k) => ret.boxes[k as '1'] !== calc.boxes[k as '1']);
  const t = today();
  return (
    <Modal wide title={`VAT return ${fmtDate(period.start)} – ${fmtDate(period.end)}`} onClose={onClose}
      footer={<>
        <button className="btn-secondary" onClick={onClose}>Close</button>
        {filed && !paid && can('bank') && boxes && boxes[5] !== 0 && <button className="btn-secondary" onClick={() => setPay(true)}>{boxes[5] > 0 ? 'Record payment to HMRC' : 'Record refund from HMRC'}</button>}
        {!filed && can('vat') && <button className="btn-primary" disabled={busy || period.end >= t || !calc} title={period.end >= t ? 'The period has not ended yet' : undefined}
          onClick={async () => {
            if (!(await confirm('File this VAT return?', { body: 'This is a simulated submission to a demo gateway. VAT-coded transactions up to the period end will be locked.', confirm: 'File return' }))) return;
            const r = await run(() => fileVatReturn(period.start, period.end));
            if (r) { toast(`${r.message} Receipt ${r.ret.receipt}`); onClose(); }
          }}>File return (demo)</button>}
      </>}>
      {!boxes ? <Loading /> : (
        <div className="space-y-4">
          {filed && <div className="rounded-xl bg-brand-50 px-4 py-2 text-sm text-brand-800 dark:bg-brand-900/30 dark:text-brand-200">Filed {fmtDate(ret.filedAt?.slice(0, 10))} · demo receipt <span className="font-mono">{ret.receipt}</span>{paid ? ' · settled' : ''}</div>}
          {changed && <div className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">Transactions in this period have changed since filing. Corrections belong in the next return.</div>}
          <table className="tbl" data-testid="vat-boxes">
            <tbody>
              {(['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const).map((k) => (
                <tr key={k} className={k === '5' ? 'font-bold' : ''}>
                  <td className="w-12 font-mono">Box {k}</td><td>{BOX_LABEL[k]}</td><td className="num" data-box={k}>{fmtPlain(boxes[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-ink-500">Boxes 6 and 7 are whole pounds, rounded down. Box 2, 8 and 9 apply to Northern Ireland goods trade and are zero for this demo.</p>
          <button className="btn-ghost" onClick={() => setShowTx((v) => !v)}><Icon name="eye" className="h-4 w-4" />{showTx ? 'Hide' : 'Show'} the {calc?.included.length ?? 0} transactions behind these figures</button>
          {showTx && calc && (
            <div className="table-wrap max-h-80 overflow-y-auto rounded-xl border border-ink-100 dark:border-ink-800">
              <table className="tbl text-xs">
                <thead><tr><th>Date</th><th>Journal</th><th>Account</th><th>Code</th><th className="text-right">Net</th><th className="text-right">VAT</th></tr></thead>
                <tbody>
                  {[...calc.included].sort((a, b) => a.date.localeCompare(b.date)).map((l) => (
                    <tr key={l.id}>
                      <td>{fmtDate(l.date)}</td>
                      <td><Link className="link" to={`/journals/${l.journalId}`} onClick={onClose}>{journals?.get(l.journalId)?.number}</Link></td>
                      <td>{accounts?.byId.get(l.accountId)?.name}</td>
                      <td>{l.taxCode}</td>
                      <td className="num">{l.vatLine ? '' : fmtPlain(l.credit - l.debit)}</td>
                      <td className="num">{l.vatLine ? fmtPlain(l.credit - l.debit) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {pay && boxes && <PayVatModal period={period} amount={boxes[5]} onClose={() => setPay(false)} />}
    </Modal>
  );
}

function PayVatModal({ period, amount, onClose }: { period: VatPeriod; amount: number; onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [bank, setBank] = useState('');
  const [date, setDate] = useState(today());
  const { run, busy } = useAction();
  const bankId = bank || banks?.[0]?.id || '';
  return (
    <Modal title={amount > 0 ? 'Pay VAT to HMRC' : 'Receive VAT refund'} onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !bankId} onClick={() => run(async () => {
        const vat = await db.accounts.where('system').equals('VAT').first();
        await postBankTransaction({ bankAccountId: bankId, date, direction: amount > 0 ? 'OUT' : 'IN', reference: 'HMRC VAT', amountsAre: 'NOTAX', lines: [{ accountId: vat!.id, taxCode: 'NOVAT', amount: Math.abs(amount), description: payDesc(period) }] }, 'VAT');
        onClose();
      }, 'VAT payment recorded')}>Record {fmtMoney(Math.abs(amount))}</button></>}>
      <p className="mb-3 text-sm text-ink-500">Records the bank movement against the VAT control account. No money moves: this is a ledger entry only.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Bank account" value={bankId} onChange={setBank} options={(banks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
        <TextField label="Date" type="date" value={date} onChange={setDate} />
      </div>
    </Modal>
  );
}

