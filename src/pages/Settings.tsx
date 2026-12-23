import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { resetDemo } from '../App';
import { db, meta } from '../db/db';
import type { VatKind, VatRate } from '../db/types';
import { addDays, fmtDate, today } from '../lib/dates';
import { uid } from '../lib/id';
import { audit } from '../ledger/audit';
import { deleteCompany, exportBackup, restoreBackup, updateSettings } from '../services/company';
import { demoRates } from '../services/providers';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { Card, DataTable, DemoTag, Loading, Modal, PageHeader, ReadOnlyNotice, SelectField, Tabs, TextField, downloadText } from '../ui/kit';
import { BrandingStep, CompanyStep, FinancialStep, SaveLabel, UsersStep, VatStep } from './Setup';

type Tab = 'company' | 'financial' | 'vat' | 'branding' | 'rates' | 'currencies' | 'users' | 'data';

export default function Settings() {
  const { settings, can, toast } = useApp();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'company';
  const setTab = (t: Tab) => setSp({ tab: t }, { replace: true });
  if (!settings) return <Loading />;
  const editable = can('settings');
  const saved = () => toast('Settings saved');
  return (
    <div>
      <PageHeader title="Settings" subtitle={settings.name} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'company', label: 'Organisation' }, { value: 'financial', label: 'Financial year' }, { value: 'vat', label: 'VAT' },
        { value: 'branding', label: 'Invoices & numbering' }, { value: 'rates', label: 'Tax rates' }, { value: 'currencies', label: 'Currencies' },
        { value: 'users', label: 'Users & roles' }, { value: 'data', label: 'Backup & data' },
      ]} />
      {!editable && tab !== 'users' && <ReadOnlyNotice />}
      <SaveLabel.Provider value="Save">
        <fieldset disabled={!editable && tab !== 'data' && tab !== 'users'} className="min-w-0">
          {tab === 'company' && <Card><CompanyStep s={settings} onDone={saved} /></Card>}
          {tab === 'financial' && <Card><FinancialStep s={settings} onDone={saved} /></Card>}
          {tab === 'vat' && <Card><VatStep s={settings} onDone={saved} /></Card>}
          {tab === 'branding' && <Card><BrandingStep s={settings} onDone={saved} /></Card>}
          {tab === 'rates' && <TaxRates editable={editable} />}
          {tab === 'currencies' && <Currencies editable={editable} />}
        </fieldset>
        {tab === 'users' && <Card><UsersStep /></Card>}
        {tab === 'data' && <DataTab />}
      </SaveLabel.Provider>
    </div>
  );
}

function TaxRates({ editable }: { editable: boolean }) {
  const rates = useLiveQuery(() => db.vatRates.toArray(), []);
  const [add, setAdd] = useState(false);
  const sorted = rates?.slice().sort((a, b) => (a.code === b.code ? a.effectiveFrom.localeCompare(b.effectiveFrom) : a.code.localeCompare(b.code)));
  return (
    <>
      <p className="mb-3 max-w-3xl text-sm text-ink-500">Rates are effective-dated: each transaction uses the rate in force on its date. To change a rate, add a new row for the same code with the date it starts; the previous row ends the day before.</p>
      <div className="card">
        <DataTable rows={sorted} rowKey={(r) => r.id}
          columns={[
            { key: 'c', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> },
            { key: 'n', header: 'Name', render: (r) => r.name },
            { key: 'k', header: 'Type', hideSm: true, render: (r) => (r.kind === 'SALES' ? 'Sales' : r.kind === 'PURCHASE' ? 'Purchases' : 'Outside VAT') },
            { key: 'r', header: 'Rate', align: 'right', render: (r) => `${r.rateBp / 100}%` },
            { key: 'f', header: 'From', render: (r) => fmtDate(r.effectiveFrom) },
            { key: 't', header: 'To', render: (r) => (r.effectiveTo ? fmtDate(r.effectiveTo) : 'Current') },
          ]} />
      </div>
      {editable && <button className="btn-secondary mt-3" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" />Add rate or rate change</button>}
      {add && <RateModal rates={rates ?? []} onClose={() => setAdd(false)} />}
    </>
  );
}

function RateModal({ rates, onClose }: { rates: VatRate[]; onClose: () => void }) {
  const [f, setF] = useState({ code: '', name: '', kind: 'SALES' as VatKind, rate: '20', from: today() });
  const { run, busy } = useAction();
  const existing = rates.filter((r) => r.code === f.code.trim().toUpperCase());
  return (
    <Modal title="Add tax rate" onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => {
        const code = f.code.trim().toUpperCase();
        if (!/^[A-Z0-9]{2,8}$/.test(code)) throw new Error('Code must be 2 to 8 letters or numbers');
        const bp = Math.round(Number(f.rate) * 100);
        if (!(bp >= 0 && bp <= 10000)) throw new Error('Rate must be between 0 and 100%');
        if (existing.some((r) => r.effectiveFrom >= f.from)) throw new Error('A row for this code already starts on or after that date');
        await db.transaction('rw', db.vatRates, db.audit, async () => {
          const open = existing.find((r) => !r.effectiveTo || r.effectiveTo >= f.from);
          if (open) await db.vatRates.put({ ...open, effectiveTo: addDays(f.from, -1) });
          await db.vatRates.add({ id: uid('vr_'), code, name: f.name.trim() || existing[0]?.name || code, kind: existing[0]?.kind ?? f.kind, rateBp: bp, effectiveFrom: f.from });
          await audit('create', 'tax rate', code, `${bp / 100}% from ${f.from}`);
        });
        onClose();
      }, 'Tax rate saved')}>Save</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} hint={existing.length ? `Changes the existing ${existing[0].name} rate` : 'New code'} />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        {!existing.length && <SelectField label="Applies to" value={f.kind} onChange={(v) => setF({ ...f, kind: v as VatKind })} options={[{ value: 'SALES', label: 'Sales' }, { value: 'PURCHASE', label: 'Purchases' }, { value: 'NONE', label: 'Outside VAT' }]} />}
        <TextField label="Rate (%)" type="number" step="0.01" value={f.rate} onChange={(v) => setF({ ...f, rate: v })} />
        <TextField label="Effective from" type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} />
      </div>
    </Modal>
  );
}

function Currencies({ editable }: { editable: boolean }) {
  const { settings } = useApp();
  const list = useLiveQuery(() => db.currencies.toArray(), []);
  const { run, busy } = useAction();
  return (
    <>
      <Card title={<span className="flex items-center gap-2">Exchange rates <DemoTag what="Demo rates" /></span>}
        actions={editable && <button className="btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={() => run(async () => {
          const rates = await demoRates.latest();
          const now = new Date().toISOString();
          await db.currencies.bulkPut(rates.map((r) => ({ ...r, updatedAt: now })));
          await audit('refresh', 'exchange rates', undefined, demoRates.name);
        }, 'Demo rates refreshed')}><Icon name="refresh" className="h-4 w-4" />Refresh</button>}>
        <label className="mb-4 flex items-center gap-3 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4" checked={!!settings?.multiCurrency} disabled={!editable} onChange={(e) => run(() => updateSettings({ multiCurrency: e.target.checked }, `multi-currency ${e.target.checked ? 'on' : 'off'}`))} />
          Allow invoices and bills in foreign currencies
        </label>
        <p className="mb-3 text-sm text-ink-500">Base currency is GBP. Rates show how many pounds one unit buys and are suggested on new documents; you can override the rate on each document. Exchange differences on payment post to Foreign exchange gains and losses.</p>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Code</th><th>Currency</th><th className="text-right">GBP per unit</th><th>Updated</th></tr></thead>
            <tbody>{(list ?? []).map((c) => <tr key={c.code}><td className="font-mono text-xs">{c.code}</td><td>{c.name}</td><td className="num">{c.rate.toFixed(4)}</td><td>{fmtDate(c.updatedAt.slice(0, 10))}</td></tr>)}</tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function DataTab() {
  const { settings, can, confirm, toast, switchCompany, companyId } = useApp();
  const { run, busy } = useAction();
  const [progress, setProgress] = useState<string | null>(null);
  const companies = useLiveQuery(() => meta.companies.toArray(), []);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Back up">
        <p className="mb-3 text-sm text-ink-500">Download everything for this company as a JSON file. Your data lives only in this browser, so keep a backup.</p>
        <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
          const b = await exportBackup();
          downloadText(`tallyo-${(settings?.name ?? 'company').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${today()}.json`, JSON.stringify(b), 'application/json');
        }, 'Backup downloaded')}><Icon name="download" className="h-4 w-4" />Download backup</button>
      </Card>
      <Card title="Restore">
        <p className="mb-3 text-sm text-ink-500">Replace this company's data with a backup file. The file is checked first: every journal must balance.</p>
        {can('data') ? (
          <label className="btn-secondary cursor-pointer"><Icon name="upload" className="h-4 w-4" />Choose backup file
            <input type="file" accept="application/json,.json" className="sr-only" onChange={async (e) => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (!file) return;
              if (!(await confirm('Replace all data in this company?', { danger: true, body: 'Everything currently in this company is replaced by the backup. This cannot be undone.', confirm: 'Restore' }))) return;
              const ok = await run(async () => { const data = JSON.parse(await file.text()); await restoreBackup(data); return true; });
              if (ok) { toast('Backup restored. Reloading…'); setTimeout(() => location.reload(), 600); }
            }} />
          </label>
        ) : <p className="text-sm text-ink-500">Your role cannot restore data.</p>}
      </Card>
      <Card title="Demo data">
        <p className="mb-3 text-sm text-ink-500">Delete the demo company and create a fresh one with 12 months of fictional transactions. Companies you created are not touched.</p>
        <button className="btn-secondary" disabled={!!progress} onClick={async () => {
          if (!(await confirm('Reset the demo company?', { danger: true, body: 'All changes made in the demo company will be lost.', confirm: 'Reset demo data' }))) return;
          try {
            const id = await resetDemo((p, l) => setProgress(`${l} (${p}%)`));
            setProgress(null);
            toast('Demo data reset');
            switchCompany(id);
          } catch (err) { setProgress(null); toast((err as Error).message, 'error'); }
        }}><Icon name="refresh" className="h-4 w-4" />{progress ?? 'Reset demo data'}</button>
      </Card>
      {can('data') && !settings?.isDemo && (
        <Card title="Delete company">
          <p className="mb-3 text-sm text-ink-500">Permanently remove this company from this browser.</p>
          <button className="btn-danger" disabled={busy || (companies?.length ?? 0) < 2} title={(companies?.length ?? 0) < 2 ? 'You need at least one other company' : undefined} onClick={async () => {
            if (!(await confirm(`Delete ${settings?.name}?`, { danger: true, body: 'All of its data is removed from this browser and cannot be recovered unless you have a backup.', confirm: 'Delete company' }))) return;
            const other = companies?.find((c) => c.id !== companyId);
            if (!other) return;
            await run(async () => { switchCompany(other.id); await deleteCompany(companyId); }, 'Company deleted');
          }}>Delete company</button>
        </Card>
      )}
    </div>
  );
}
