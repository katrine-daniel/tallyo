import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import type { CompanySettings, Role, User } from '../db/types';
import { MONTH_NAMES, daysInMonth, isValidISO } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney, type Pence } from '../lib/money';
import { chartFromCsv, defaultChart } from '../ledger/coa';
import { postOpeningBalances, saveContact } from '../services/accounting';
import { createBankAccount, markSetup, tx, updateSettings } from '../services/company';
import { parseCsv } from '../services/bank';
import { saveItem } from '../services/inventory';
import { useAction, useApp } from '../state/app';
import { ROLE_LABEL } from '../state/session';
import { Icon, Logo } from '../ui/Icon';
import { ErrorBox, MoneyInput, SelectField, TextField, downloadText } from '../ui/kit';

export const STEPS: { key: string; title: string; blurb: string }[] = [
  { key: 'company', title: 'Company details', blurb: 'Who you are and where you trade.' },
  { key: 'financial', title: 'Financial year', blurb: 'Year end, base currency and when you start using Tallyo.' },
  { key: 'vat', title: 'VAT', blurb: 'Registration, scheme and return periods.' },
  { key: 'chart', title: 'Chart of accounts', blurb: 'Use the UK default or import your own.' },
  { key: 'bank', title: 'Bank accounts', blurb: 'Accounts you will reconcile.' },
  { key: 'opening', title: 'Opening balances', blurb: 'Balances at your conversion date.' },
  { key: 'branding', title: 'Invoices', blurb: 'Branding, payment terms and numbering.' },
  { key: 'contacts', title: 'Import contacts & products', blurb: 'Bring customers, suppliers and products from CSV.' },
  { key: 'users', title: 'Users and roles', blurb: 'Invite your team and adviser.' },
];

const INDUSTRIES = ['Professional services', 'Design and print', 'Construction and trades', 'Retail', 'Hospitality', 'Health and wellbeing', 'Technology', 'Charity / non-profit', 'Manufacturing', 'Other'];

export default function Setup() {
  const { settings } = useApp();
  const [step, setStep] = useState(() => {
    const i = STEPS.findIndex((s) => !settings?.setup[s.key]);
    return i === -1 ? STEPS.length : i;
  });
  if (!settings) return null;
  const done = STEPS.filter((s) => settings.setup[s.key]).length;
  const next = () => setStep((s) => Math.min(STEPS.length, s + 1));
  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-200 bg-white px-4 py-3 dark:border-ink-800 dark:bg-ink-900">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <Logo className="h-8 w-8" /><span className="font-bold">Set up {settings.name}</span>
          <span className="ml-auto text-sm text-ink-500">{done} of {STEPS.length} done</span>
          {settings.setup.done && <Link to="/dashboard" className="btn-secondary">Back to dashboard</Link>}
        </div>
      </header>
      <div className="mx-auto grid max-w-5xl gap-6 px-4 py-6 md:grid-cols-[230px,1fr]">
        <ol className="flex gap-2 overflow-x-auto md:flex-col" aria-label="Setup steps">
          {[...STEPS, { key: 'finish', title: 'Checklist', blurb: '' }].map((s, i) => (
            <li key={s.key}>
              <button onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined} className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm ${step === i ? 'bg-brand-50 font-semibold text-brand-800 dark:bg-brand-900/40 dark:text-brand-200' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${settings.setup[s.key] ? 'bg-brand-600 text-white' : 'bg-ink-200 text-ink-600 dark:bg-ink-700 dark:text-ink-200'}`}>{settings.setup[s.key] ? '✓' : i + 1}</span>
                {s.title}
              </button>
            </li>
          ))}
        </ol>
        <div className="card p-5 sm:p-6">
          {step < STEPS.length && (
            <div className="mb-5">
              <h1 className="text-xl font-bold">{STEPS[step].title}</h1>
              <p className="text-sm text-ink-500">{STEPS[step].blurb}</p>
            </div>
          )}
          {step === 0 && <CompanyStep s={settings} onDone={next} />}
          {step === 1 && <FinancialStep s={settings} onDone={next} />}
          {step === 2 && <VatStep s={settings} onDone={next} />}
          {step === 3 && <ChartStep onDone={next} />}
          {step === 4 && <BankStep onDone={next} />}
          {step === 5 && <OpeningStep s={settings} onDone={next} />}
          {step === 6 && <BrandingStep s={settings} onDone={next} />}
          {step === 7 && <ImportStep onDone={next} />}
          {step === 8 && <UsersStep onDone={next} />}
          {step === STEPS.length && <Checklist s={settings} go={setStep} />}
        </div>
      </div>
    </div>
  );
}

/** Lets Settings reuse the wizard steps with a plain "Save" button. */
export const SaveLabel = createContext<string | null>(null);

function Footer({ onSave, busy, skip, label }: { onSave: () => void; busy?: boolean; skip?: () => void; label?: string }) {
  const ctxLabel = useContext(SaveLabel);
  label = ctxLabel ?? label ?? 'Save and continue';
  if (ctxLabel) skip = undefined;
  return (
    <div className="mt-6 flex justify-end gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
      {skip && <button type="button" className="btn-ghost" onClick={skip}>Skip for now</button>}
      <button type="button" className="btn-primary" disabled={busy} onClick={onSave}>{label}<Icon name="arrowRight" className="h-4 w-4" /></button>
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) { return <div className="grid gap-4 sm:grid-cols-2">{children}</div>; }

export function CompanyStep({ s, onDone }: { s: CompanySettings; onDone: () => void }) {
  const [f, setF] = useState({ name: s.name, legalName: s.legalName, companyNumber: s.companyNumber ?? '', industry: s.industry, line1: s.address.line1 ?? '', city: s.address.city ?? '', postcode: s.address.postcode ?? '', email: s.email ?? '', phone: s.phone ?? '' });
  const { run, busy } = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  return (
    <>
      <Grid>
        <TextField label="Trading name" required value={f.name} onChange={set('name')} />
        <TextField label="Legal name" value={f.legalName} onChange={set('legalName')} />
        <TextField label="Company number" value={f.companyNumber} onChange={set('companyNumber')} hint="Optional. 8 characters for UK companies." />
        <SelectField label="Industry" value={f.industry} onChange={set('industry')} options={INDUSTRIES.map((i) => ({ value: i, label: i }))} />
        <TextField label="Address" value={f.line1} onChange={set('line1')} />
        <TextField label="Town or city" value={f.city} onChange={set('city')} />
        <TextField label="Postcode" value={f.postcode} onChange={set('postcode')} />
        <TextField label="Accounts email" type="email" value={f.email} onChange={set('email')} />
        <TextField label="Phone" value={f.phone} onChange={set('phone')} />
      </Grid>
      <Footer busy={busy} onSave={() => run(async () => {
        if (!f.name.trim()) throw new Error('Trading name is required');
        if (f.companyNumber && !/^[A-Z0-9]{8}$/i.test(f.companyNumber)) throw new Error('Company number should be 8 letters or digits');
        await updateSettings({ name: f.name.trim(), legalName: f.legalName || f.name, companyNumber: f.companyNumber || undefined, industry: f.industry, email: f.email || undefined, phone: f.phone || undefined, address: { line1: f.line1, city: f.city, postcode: f.postcode, country: 'United Kingdom' } });
        await markSetup('company');
        onDone();
      }, 'Company details saved')} />
    </>
  );
}

export function FinancialStep({ s, onDone }: { s: CompanySettings; onDone: () => void }) {
  const [m, setM] = useState(String(s.fyEndMonth));
  const [d, setD] = useState(String(s.fyEndDay));
  const [conv, setConv] = useState(s.conversionDate);
  const [ccy, setCcy] = useState(s.baseCurrency);
  const hasJournals = useLiveQuery(() => db.journals.count(), []);
  const { run, busy } = useAction();
  return (
    <>
      <Grid>
        <SelectField label="Financial year ends - month" value={m} onChange={setM} options={MONTH_NAMES.map((n, i) => ({ value: String(i + 1), label: n }))} />
        <TextField label="Financial year ends - day" type="number" min={1} max={31} value={d} onChange={setD} />
        <SelectField label="Base currency" value={ccy} onChange={setCcy} options={[{ value: 'GBP', label: 'GBP - Pound sterling' }]} hint="UK businesses report in GBP. Invoices and bills can use other currencies." />
        <TextField label="Conversion date" type="date" value={conv} onChange={setConv} hint={hasJournals ? 'Locked: transactions already exist.' : 'The first day you record transactions in Tallyo. Opening balances are dated the day before.'} disabled={!!hasJournals} />
      </Grid>
      <Footer busy={busy} onSave={() => run(async () => {
        const mm = Number(m); const dd = Number(d);
        if (!(dd >= 1 && dd <= daysInMonth(2025, mm))) throw new Error('That day does not exist in the chosen month');
        if (!isValidISO(conv)) throw new Error('Enter a valid conversion date');
        await updateSettings({ fyEndMonth: mm, fyEndDay: dd, baseCurrency: ccy, ...(hasJournals ? {} : { conversionDate: conv, vatFirstPeriodStart: s.vatFirstPeriodStart && s.vatFirstPeriodStart > conv ? s.vatFirstPeriodStart : conv }) });
        await markSetup('financial');
        onDone();
      }, 'Financial year saved')} />
    </>
  );
}

export function VatStep({ s, onDone }: { s: CompanySettings; onDone: () => void }) {
  const [reg, setReg] = useState(s.vatRegistered);
  const [num, setNum] = useState(s.vatNumber ?? '');
  const [scheme, setScheme] = useState(s.vatScheme);
  const [months, setMonths] = useState(String(s.vatPeriodMonths));
  const [first, setFirst] = useState(s.vatFirstPeriodStart ?? s.conversionDate);
  const [flat, setFlat] = useState(String((s.flatRateBp ?? 1450) / 100));
  const { run, busy } = useAction();
  return (
    <>
      <label className="mb-4 flex items-center gap-3 text-sm font-medium"><input type="checkbox" className="h-4 w-4" checked={reg} onChange={(e) => setReg(e.target.checked)} />The business is VAT registered</label>
      {reg && (
        <Grid>
          <TextField label="VAT registration number" value={num} onChange={setNum} placeholder="GB123456789" hint="9 digits, optionally with GB prefix." />
          <SelectField label="VAT scheme" value={scheme} onChange={(v) => setScheme(v as CompanySettings['vatScheme'])} options={[{ value: 'STANDARD', label: 'Standard (invoice/accrual basis)' }, { value: 'CASH', label: 'Cash accounting' }, { value: 'FLAT_RATE', label: 'Flat rate scheme' }]}
            hint={scheme !== 'STANDARD' ? 'Recorded for reference. In this demo, returns are calculated on the standard accrual basis.' : undefined} />
          <SelectField label="Return period" value={months} onChange={setMonths} options={[{ value: '3', label: 'Quarterly' }, { value: '1', label: 'Monthly' }, { value: '12', label: 'Annual' }]} />
          <TextField label="First period starts" type="date" value={first} onChange={setFirst} />
          {scheme === 'FLAT_RATE' && <TextField label="Flat rate %" type="number" step="0.5" value={flat} onChange={setFlat} />}
        </Grid>
      )}
      <Footer busy={busy} onSave={() => run(async () => {
        if (reg && !/^(GB)?\d{9}$/.test(num.replace(/\s/g, '').toUpperCase())) throw new Error('VAT number must be 9 digits, optionally starting GB');
        if (reg && !isValidISO(first)) throw new Error('Enter the first VAT period start date');
        await updateSettings({ vatRegistered: reg, vatNumber: reg ? num.replace(/\s/g, '').toUpperCase() : undefined, vatScheme: scheme, vatPeriodMonths: Number(months) as 1 | 3 | 12, vatFirstPeriodStart: first, flatRateBp: scheme === 'FLAT_RATE' ? Math.round(Number(flat) * 100) : undefined });
        await markSetup('vat');
        onDone();
      }, 'VAT settings saved')} />
    </>
  );
}

function ChartStep({ onDone }: { onDone: () => void }) {
  const count = useLiveQuery(() => db.accounts.count(), []);
  const journals = useLiveQuery(() => db.journals.count(), []);
  const [csv, setCsv] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const { run, busy } = useAction();
  const sample = 'Code,Name,Type,System,TaxCode\n4000,Sales,Sales,DEFAULT_SALES,S20\n5000,Cost of sales,Direct costs,COGS,NOVAT\n6000,Rent,Overheads,,S20P\n1100,Debtors,Current asset,AR,\n2100,Creditors,Current liability,AP,\n2200,VAT,Current liability,VAT,\n3100,Retained earnings,Equity,RETAINED,';
  return (
    <>
      <p className="text-sm">You currently have <b>{count ?? '…'}</b> accounts from the UK default chart (sales, cost of sales, overheads, fixed assets, VAT control, PAYE, retained earnings and more).</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-ink-200 p-4 dark:border-ink-800">
          <h3 className="font-semibold">Use the UK default</h3>
          <p className="mt-1 text-sm text-ink-500">Recommended for most small businesses. You can add or archive accounts later.</p>
          <button className="btn-secondary mt-3" disabled={busy || !!journals} onClick={() => run(async () => {
            await tx(async () => { const banks = (await db.accounts.toArray()).filter((a) => a.subtype === 'BANK'); await db.accounts.clear(); await db.accounts.bulkPut([...defaultChart(), ...banks]); });
          }, 'UK default chart applied')}>Restore UK default</button>
        </div>
        <div className="rounded-xl border border-ink-200 p-4 dark:border-ink-800">
          <h3 className="font-semibold">Import from CSV</h3>
          <p className="mt-1 text-sm text-ink-500">Columns: Code, Name, Type, System (optional), TaxCode (optional). Missing system accounts are added automatically.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => downloadText('chart-template.csv', sample)}>Download template</button>
            <label className="btn-ghost cursor-pointer px-2 py-1 text-xs">Choose file<input type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} /></label>
          </div>
          <textarea className="input mt-2 h-28 font-mono text-xs" placeholder="Paste CSV here" value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="Chart of accounts CSV" />
          <button className="btn-secondary mt-2" disabled={busy || !csv.trim() || !!journals} onClick={() => run(async () => {
            const { rows } = parseCsv(csv);
            const { accounts, errors: errs } = chartFromCsv(rows);
            setErrors(errs);
            if (errs.length) throw new Error(`${errs.length} row(s) need fixing`);
            await tx(async () => { const banks = (await db.accounts.toArray()).filter((a) => a.subtype === 'BANK'); await db.accounts.clear(); await db.accounts.bulkPut([...accounts, ...banks]); });
          }, 'Chart imported')}>Import chart</button>
          {!!journals && <p className="mt-2 text-xs text-ink-500">Transactions exist, so the chart can no longer be replaced. Edit accounts individually instead.</p>}
        </div>
      </div>
      {errors.length > 0 && <div className="mt-3"><ErrorBox error={errors.slice(0, 8).join(' · ')} /></div>}
      <Footer busy={busy} onSave={() => run(async () => { await markSetup('chart'); onDone(); })} />
    </>
  );
}

function BankStep({ onDone }: { onDone: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [f, setF] = useState({ name: 'Business Current Account', code: '1000', sortCode: '', accountNumber: '', feed: true });
  const { run, busy } = useAction();
  return (
    <>
      {banks && banks.length > 0 && (
        <ul className="mb-4 divide-y divide-ink-100 rounded-xl border border-ink-200 dark:divide-ink-800 dark:border-ink-800">
          {banks.map((b) => <li key={b.id} className="flex items-center justify-between px-4 py-2 text-sm"><span><b>{b.name}</b> {b.sortCode && `· ${b.sortCode}`} {b.accountNumber && `· ****${b.accountNumber.slice(-4)}`}</span><span className="text-ink-500">{b.feed === 'DEMO' ? 'Demo feed' : 'Manual / CSV'}</span></li>)}
        </ul>
      )}
      <Grid>
        <TextField label="Account name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <TextField label="Ledger code" value={f.code} onChange={(v) => setF({ ...f, code: v })} hint="Must be unique, e.g. 1000" />
        <TextField label="Sort code" value={f.sortCode} onChange={(v) => setF({ ...f, sortCode: v })} placeholder="00-00-00" hint="Use made-up numbers in this demo." />
        <TextField label="Account number" value={f.accountNumber} onChange={(v) => setF({ ...f, accountNumber: v })} placeholder="8 digits" />
      </Grid>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.feed} onChange={(e) => setF({ ...f, feed: e.target.checked })} />Connect the Demo bank feed (simulated transactions)</label>
      <button className="btn-secondary mt-3" disabled={busy} onClick={() => run(async () => {
        if (!f.name.trim() || !/^\d{3,6}$/.test(f.code)) throw new Error('Enter a name and a numeric code');
        if (f.sortCode && !/^\d{2}-?\d{2}-?\d{2}$/.test(f.sortCode)) throw new Error('Sort code should be 6 digits');
        if (f.accountNumber && !/^\d{8}$/.test(f.accountNumber)) throw new Error('Account number should be 8 digits');
        await createBankAccount({ name: f.name.trim(), code: f.code, sortCode: f.sortCode || undefined, accountNumber: f.accountNumber || undefined, feed: f.feed ? 'DEMO' : 'NONE' });
        setF({ name: '', code: String(Number(f.code) + 10), sortCode: '', accountNumber: '', feed: false });
      }, 'Bank account added')}><Icon name="plus" className="h-4 w-4" />Add bank account</button>
      <Footer busy={busy} onSave={() => run(async () => { if (!banks?.length) throw new Error('Add at least one bank account'); await markSetup('bank'); onDone(); })} />
    </>
  );
}

function OpeningStep({ s, onDone }: { s: CompanySettings; onDone: () => void }) {
  const accounts = useLiveQuery(() => db.accounts.toArray(), []);
  const [vals, setVals] = useState<Record<string, { d: Pence; c: Pence }>>({});
  const { run, busy } = useAction();
  const list = useMemo(() => (accounts ?? []).filter((a) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(a.type) && a.system !== 'AR' && a.system !== 'AP' && a.system !== 'OPENING_BAL').sort((a, b) => a.code.localeCompare(b.code)), [accounts]);
  const totD = Object.values(vals).reduce((t, v) => t + (v.d || 0), 0);
  const totC = Object.values(vals).reduce((t, v) => t + (v.c || 0), 0);
  return (
    <>
      <p className="mb-3 text-sm text-ink-500">Enter balances from your last balance sheet as at the day before {s.conversionDate}. Any difference goes to <i>Opening balance adjustments</i>. Enter outstanding customer invoices and supplier bills as invoices and bills dated before the conversion date so they can be paid.</p>
      <div className="table-wrap max-h-96 overflow-y-auto rounded-xl border border-ink-200 dark:border-ink-800">
        <table className="tbl">
          <thead><tr><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td>{a.code} · {a.name}</td>
                <td className="w-36"><MoneyInput ariaLabel={`${a.name} debit`} value={vals[a.id]?.d ?? null} onChange={(p) => setVals({ ...vals, [a.id]: { d: p ?? 0, c: vals[a.id]?.c ?? 0 } })} /></td>
                <td className="w-36"><MoneyInput ariaLabel={`${a.name} credit`} value={vals[a.id]?.c ?? null} onChange={(p) => setVals({ ...vals, [a.id]: { c: p ?? 0, d: vals[a.id]?.d ?? 0 } })} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="font-semibold"><td>Totals (difference {fmtMoney(totD - totC)})</td><td className="num">{fmtMoney(totD)}</td><td className="num">{fmtMoney(totC)}</td></tr></tfoot>
        </table>
      </div>
      <Footer busy={busy} skip={() => run(async () => { await markSetup('opening'); onDone(); })} label="Post opening balances" onSave={() => run(async () => {
        const entries = Object.entries(vals).filter(([, v]) => v.d || v.c).map(([accountId, v]) => ({ accountId, debit: v.d, credit: v.c }));
        for (const e of entries) if (e.debit && e.credit) throw new Error('Enter either a debit or a credit for each account');
        if (entries.length === 0) throw new Error('Enter at least one balance, or skip this step');
        await postOpeningBalances(entries);
        const banks = await db.bankAccounts.toArray();
        for (const b of banks) { const v = vals[b.id]; if (v) await db.bankAccounts.put({ ...b, statementOpening: v.d - v.c }); }
        await markSetup('opening');
        onDone();
      }, 'Opening balances posted')} />
    </>
  );
}

export function BrandingStep({ s, onDone }: { s: CompanySettings; onDone: () => void }) {
  const [b, setB] = useState(s.branding);
  const [terms, setTerms] = useState(String(s.paymentTermsDays));
  const [billTerms, setBillTerms] = useState(String(s.billTermsDays));
  const [num, setNum] = useState(s.numbering);
  const { run, busy } = useAction();
  const { toast } = useApp();
  return (
    <>
      <Grid>
        <TextField label="Accent colour" type="color" value={b.accent} onChange={(v) => setB({ ...b, accent: v })} />
        <div>
          <span className="label">Logo</span>
          <div className="flex items-center gap-3">
            {b.logoDataUrl ? <img src={b.logoDataUrl} alt="Logo preview" className="h-12 max-w-[120px] object-contain" /> : <span className="text-sm text-ink-500">No logo</span>}
            <label className="btn-secondary cursor-pointer">Upload<input type="file" accept="image/png,image/jpeg,image/svg+xml" className="sr-only" onChange={(e) => {
              const f = e.target.files?.[0]; if (!f) return;
              if (f.size > 500_000) { toast('Please choose a logo under 500 KB', 'error'); return; }
              const r = new FileReader(); r.onload = () => setB({ ...b, logoDataUrl: String(r.result) }); r.readAsDataURL(f);
            }} /></label>
            {b.logoDataUrl && <button className="btn-ghost" onClick={() => setB({ ...b, logoDataUrl: undefined })}>Remove</button>}
          </div>
        </div>
        <TextField label="Customer payment terms (days)" type="number" min={0} value={terms} onChange={setTerms} />
        <TextField label="Supplier payment terms (days)" type="number" min={0} value={billTerms} onChange={setBillTerms} />
        <TextField label="Payment instructions" value={b.paymentInstructions} onChange={(v) => setB({ ...b, paymentInstructions: v })} className="sm:col-span-2" />
        <TextField label="Invoice footer" value={b.footer} onChange={(v) => setB({ ...b, footer: v })} className="sm:col-span-2" />
      </Grid>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={b.showVatNumber} onChange={(e) => setB({ ...b, showVatNumber: e.target.checked })} />Show VAT number on invoices</label>
      <h3 className="mb-2 mt-5 font-semibold">Numbering</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        {(['INV', 'QUOTE', 'SCN', 'BILL', 'PO'] as const).map((k) => (
          <div key={k} className="grid grid-cols-2 gap-2">
            <TextField label={`${k === 'SCN' ? 'Credit note' : k === 'INV' ? 'Invoice' : k === 'QUOTE' ? 'Quote' : k === 'PO' ? 'PO' : 'Bill'} prefix`} value={num[k].prefix} onChange={(v) => setNum({ ...num, [k]: { ...num[k], prefix: v } })} />
            <TextField label="Next no." type="number" min={1} value={num[k].next} onChange={(v) => setNum({ ...num, [k]: { ...num[k], next: Math.max(1, Number(v) || 1) } })} />
          </div>
        ))}
      </div>
      <Footer busy={busy} onSave={() => run(async () => {
        await updateSettings({ branding: b, paymentTermsDays: Math.max(0, Number(terms) || 0), billTermsDays: Math.max(0, Number(billTerms) || 0), numbering: num });
        await markSetup('branding');
        onDone();
      }, 'Invoice settings saved')} />
    </>
  );
}

function ImportStep({ onDone }: { onDone: () => void }) {
  const [contacts, setContacts] = useState('');
  const [products, setProducts] = useState('');
  const [report, setReport] = useState('');
  const { run, busy } = useAction();
  const cSample = 'Name,Type,Email,Phone,Address,City,Postcode,Currency,PaymentTermsDays\nRiverside Cafe,Customer,hello@riverside.example.test,01234 567890,1 Quay Street,Bristol,BS1 1ZZ,GBP,30\nPaper Co,Supplier,accounts@paperco.example.test,,,,,GBP,30';
  const pSample = 'Code,Name,SalePrice,PurchasePrice,Tracked\nSVC-HR,Consulting hour,85.00,,no\nMUG,Branded mug,9.50,3.80,yes';
  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        {[['Contacts', contacts, setContacts, cSample, 'contacts-template.csv'] as const, ['Products', products, setProducts, pSample, 'products-template.csv'] as const].map(([label, val, set, sample, file]) => (
          <div key={label}>
            <div className="mb-1 flex items-center justify-between"><span className="label mb-0">{label} CSV</span>
              <span className="flex gap-1">
                <button className="btn-ghost px-2 py-1 text-xs" onClick={() => downloadText(file, sample)}>Template</button>
                <label className="btn-ghost cursor-pointer px-2 py-1 text-xs">File<input type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) set(await f.text()); }} /></label>
              </span>
            </div>
            <textarea className="input h-36 font-mono text-xs" value={val} onChange={(e) => set(e.target.value)} placeholder="Paste CSV" aria-label={`${label} CSV`} />
          </div>
        ))}
      </div>
      {report && <p className="mt-3 rounded-lg bg-brand-50 p-3 text-sm text-brand-900 dark:bg-brand-900/30 dark:text-brand-100" role="status">{report}</p>}
      <button className="btn-secondary mt-3" disabled={busy || (!contacts.trim() && !products.trim())} onClick={() => run(async () => {
        let c = 0, p = 0; const errs: string[] = [];
        if (contacts.trim()) {
          for (const [i, r] of parseCsv(contacts).rows.entries()) {
            const type = (r.Type ?? '').toLowerCase();
            try { await saveContact({ name: r.Name ?? '', isCustomer: type !== 'supplier', isSupplier: type === 'supplier' || type === 'both', email: r.Email || undefined, phone: r.Phone || undefined, address: { line1: r.Address, city: r.City, postcode: r.Postcode }, currency: (r.Currency || 'GBP').toUpperCase(), paymentTermsDays: r.PaymentTermsDays ? Number(r.PaymentTermsDays) : undefined }); c++; }
            catch (e) { errs.push(`Contact row ${i + 2}: ${(e as Error).message}`); }
          }
        }
        if (products.trim()) {
          for (const [i, r] of parseCsv(products).rows.entries()) {
            const tracked = /^(y|yes|true|1)$/i.test(r.Tracked ?? '');
            const sp = Math.round(Number(r.SalePrice || 0) * 100); const pp = Math.round(Number(r.PurchasePrice || 0) * 100);
            try { await saveItem({ code: r.Code ?? '', name: r.Name ?? '', sells: true, buys: pp > 0 || tracked, salePrice: sp, purchasePrice: pp, saleAccountId: tracked ? 'acc_4010' : 'acc_4000', saleTaxCode: 'S20', purchaseAccountId: 'acc_5010', purchaseTaxCode: 'S20P', tracked }); p++; }
            catch (e) { errs.push(`Product row ${i + 2}: ${(e as Error).message}`); }
          }
        }
        setReport(`Imported ${c} contact(s) and ${p} product(s).${errs.length ? ` ${errs.length} problem(s): ${errs.slice(0, 4).join('; ')}` : ''}`);
      })}>Import</button>
      <Footer busy={busy} skip={() => run(async () => { await markSetup('contacts'); onDone(); })} onSave={() => run(async () => { await markSetup('contacts'); onDone(); })} />
    </>
  );
}

export function UsersStep({ onDone }: { onDone?: () => void }) {
  const users = useLiveQuery(() => db.users.toArray(), []);
  const [f, setF] = useState<{ name: string; email: string; role: Role }>({ name: '', email: '', role: 'BOOKKEEPER' });
  const { run, busy } = useAction();
  const { can } = useApp();
  const editable = can('users');
  const roles = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));
  return (
    <>
      <div className="table-wrap rounded-xl border border-ink-200 dark:border-ink-800">
        <table className="tbl">
          <thead><tr><th>Name</th><th className="hidden sm:table-cell">Email</th><th>Role</th><th>Active</th></tr></thead>
          <tbody>
            {(users ?? []).map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td className="hidden sm:table-cell">{u.email}</td>
                <td>
                  <select className="input py-1" aria-label={`Role for ${u.name}`} disabled={!editable || u.role === 'OWNER'} value={u.role} onChange={(e) => run(async () => { await db.users.put({ ...u, role: e.target.value as Role }); }, 'Role updated')}>
                    {roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </select>
                </td>
                <td><input type="checkbox" aria-label={`${u.name} active`} disabled={!editable || u.role === 'OWNER'} checked={u.active} onChange={(e) => run(async () => { await db.users.put({ ...u, active: e.target.checked }); })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="mt-4 grid items-end gap-3 sm:grid-cols-[1fr,1fr,160px,auto]">
          <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
          <TextField label="Email" type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} />
          <SelectField label="Role" value={f.role} onChange={(v) => setF({ ...f, role: v as Role })} options={roles} />
          <button className="btn-secondary" disabled={busy} onClick={() => run(async () => {
            if (!f.name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new Error('Enter a name and a valid email');
            const u: User = { id: uid('u_'), name: f.name.trim(), email: f.email.trim(), role: f.role, active: true };
            await db.users.add(u);
            setF({ name: '', email: '', role: 'BOOKKEEPER' });
          }, 'User added (demo: no invitation email is sent)')}>Add user</button>
        </div>
      )}
      {onDone && <Footer busy={busy} onSave={() => run(async () => { await markSetup('users'); onDone(); })} />}
    </>
  );
}

function Checklist({ s, go }: { s: CompanySettings; go: (i: number) => void }) {
  const nav = useNavigate();
  const { run } = useAction();
  const done = STEPS.filter((x) => s.setup[x.key]).length;
  const pct = Math.round((done / STEPS.length) * 100);
  return (
    <div>
      <h1 className="text-xl font-bold">Setup checklist</h1>
      <div className="mt-3 h-3 overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Setup progress"><div className="h-full bg-brand-600" style={{ width: `${pct}%` }} /></div>
      <p className="mt-2 text-sm text-ink-500">{pct}% complete</p>
      <ul className="mt-4 space-y-2">
        {STEPS.map((x, i) => (
          <li key={x.key} className="flex items-center justify-between rounded-xl border border-ink-200 px-4 py-3 dark:border-ink-800">
            <span className="flex items-center gap-2 text-sm"><span className={s.setup[x.key] ? 'text-brand-600' : 'text-ink-300'}><Icon name={s.setup[x.key] ? 'check' : 'info'} /></span>{x.title}</span>
            <button className="btn-ghost px-2 py-1 text-sm" onClick={() => go(i)}>{s.setup[x.key] ? 'Review' : 'Do this'}</button>
          </li>
        ))}
      </ul>
      <div className="mt-6 flex justify-end">
        <button className="btn-primary" onClick={() => run(async () => { await updateSettings({ setup: { ...s.setup, done: true } }, 'setup finished'); nav('/dashboard'); }, 'Setup complete. Welcome to Tallyo!')}>
          {done === STEPS.length ? 'Finish setup' : 'Finish now, complete the rest later'}
        </button>
      </div>
    </div>
  );
}
