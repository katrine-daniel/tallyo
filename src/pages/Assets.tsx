import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/db';
import type { FixedAsset } from '../db/types';
import { addMonths, endOfMonth, fmtDate, startOfMonth, today } from '../lib/dates';
import { fmtMoney, type Pence } from '../lib/money';
import { disposeAsset, lastDepreciatedTo, monthlyDepreciation, registerAsset, runDepreciation } from '../services/assets';
import { useAction, useApp } from '../state/app';
import { useAccounts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountField, Badge, DataTable, Empty, Modal, MoneyField, PageHeader, SelectField, Stat, Tabs, TextField } from '../ui/kit';

export default function Assets() {
  const { can, toast } = useApp();
  const { run, busy } = useAction();
  const [tab, setTab] = useState<'REGISTERED' | 'DISPOSED'>('REGISTERED');
  const [add, setAdd] = useState(false);
  const [dispose, setDispose] = useState<FixedAsset | null>(null);
  const [runTo, setRunTo] = useState(endOfMonth(addMonths(startOfMonth(today()), -1)));
  const data = useLiveQuery(async () => {
    const assets = await db.assets.toArray();
    const deps = await db.depreciation.toArray();
    const rows = assets.map((a) => {
      const accum = a.openingAccum + deps.filter((d) => d.assetId === a.id).reduce((s, d) => s + d.amount, 0);
      return { a, accum, nbv: a.status === 'DISPOSED' ? 0 : a.cost - accum, next: a.status === 'DISPOSED' ? 0 : monthlyDepreciation(a, accum) };
    });
    return { rows, last: await lastDepreciatedTo() };
  }, []);
  const accounts = useAccounts();
  const rows = data?.rows.filter((r) => r.a.status === tab);
  const reg = data?.rows.filter((r) => r.a.status === 'REGISTERED') ?? [];
  return (
    <div>
      <PageHeader title="Fixed assets" subtitle="Register assets you have bought, then post monthly depreciation."
        actions={can('assets') && <button className="btn-primary" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" />Register asset</button>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Cost" value={fmtMoney(reg.reduce((s, r) => s + r.a.cost, 0))} sub={`${reg.length} registered assets`} />
        <Stat label="Net book value" value={fmtMoney(reg.reduce((s, r) => s + r.nbv, 0))} />
        <Stat label="Depreciated to" value={data?.last ? fmtDate(data.last) : 'Not yet run'} sub={`Next month about ${fmtMoney(reg.reduce((s, r) => s + r.next, 0))}`} />
      </div>
      {can('assets') && (
        <div className="card mb-4 flex flex-wrap items-end gap-3 p-4">
          <div><label className="label" htmlFor="dep-to">Run depreciation up to</label><input id="dep-to" type="month" className="input" value={runTo.slice(0, 7)} onChange={(e) => e.target.value && setRunTo(endOfMonth(`${e.target.value}-01`))} /></div>
          <button className="btn-secondary" disabled={busy} onClick={async () => { const n = await run(() => runDepreciation(runTo)); if (n !== undefined) toast(n ? `Posted depreciation for ${n} month${n === 1 ? '' : 's'}` : 'Depreciation is already up to date', n ? 'ok' : 'info'); }}>Run depreciation</button>
          <p className="text-xs text-ink-500">One journal per month. Months already posted or inside a locked period are skipped.</p>
        </div>
      )}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'REGISTERED', label: 'Registered', count: reg.length }, { value: 'DISPOSED', label: 'Disposed', count: (data?.rows.length ?? 0) - reg.length }]} />
      <div className="card">
        <DataTable rows={rows} rowKey={(r) => r.a.id} search={(r) => `${r.a.number} ${r.a.name}`}
          empty={<Empty icon="building" title={tab === 'REGISTERED' ? 'No registered assets' : 'No disposed assets'} body="Record the purchase as a bill or bank payment coded to a fixed asset account, then register it here." />}
          columns={[
            { key: 'n', header: 'Asset', sort: (r) => r.a.number, render: (r) => <div><div className="font-medium">{r.a.name}</div><div className="text-xs text-ink-500">{r.a.number} · {accounts?.byId.get(r.a.assetAccountId)?.name}</div></div> },
            { key: 'd', header: 'Purchased', hideSm: true, sort: (r) => r.a.purchaseDate, render: (r) => fmtDate(r.a.purchaseDate) },
            { key: 'm', header: 'Method', hideSm: true, render: (r) => (r.a.method === 'SL' ? `Straight line, ${r.a.lifeMonths} months` : r.a.method === 'DB' ? `Reducing balance, ${(r.a.rateBp ?? 0) / 100}%` : 'None') },
            { key: 'c', header: 'Cost', align: 'right', sort: (r) => r.a.cost, render: (r) => fmtMoney(r.a.cost) },
            { key: 'ad', header: 'Depreciation', align: 'right', hideSm: true, render: (r) => fmtMoney(r.accum) },
            { key: 'nbv', header: tab === 'REGISTERED' ? 'Book value' : 'Proceeds', align: 'right', render: (r) => (tab === 'REGISTERED' ? fmtMoney(r.nbv) : <span>{fmtMoney(r.a.disposalProceeds ?? 0)}<div className="text-xs text-ink-500">{fmtDate(r.a.disposedDate)}</div></span>) },
            { key: 'x', header: '', render: (r) => r.a.status === 'REGISTERED' ? (can('assets') && <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setDispose(r.a)}>Dispose</button>) : r.a.disposalJournalId ? <Link className="link text-xs" to={`/journals/${r.a.disposalJournalId}`}>Journal</Link> : <Badge status="VOIDED" label="Disposed" /> },
          ]} />
      </div>
      {add && <AssetModal onClose={() => setAdd(false)} />}
      {dispose && <DisposeModal asset={dispose} nbv={data?.rows.find((r) => r.a.id === dispose.id)?.nbv ?? 0} onClose={() => setDispose(null)} />}
    </div>
  );
}

function AssetModal({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ name: '', assetAccountId: 'acc_1510', accumAccountId: 'acc_1515', expenseAccountId: 'acc_6300', purchaseDate: today(), cost: null as Pence | null, residual: 0 as Pence | null, method: 'SL' as FixedAsset['method'], lifeMonths: '36', rate: '25', depStart: startOfMonth(today()), openingAccum: 0 as Pence | null });
  const { run, busy } = useAction();
  const up = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  return (
    <Modal wide title="Register fixed asset" onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => {
        await registerAsset({ name: f.name, assetAccountId: f.assetAccountId, accumAccountId: f.accumAccountId, expenseAccountId: f.expenseAccountId, purchaseDate: f.purchaseDate, cost: f.cost ?? 0, residual: f.residual ?? 0, method: f.method, lifeMonths: f.method === 'SL' ? Number(f.lifeMonths) : undefined, rateBp: f.method === 'DB' ? Math.round(Number(f.rate) * 100) : undefined, depStart: f.depStart, openingAccum: f.openingAccum ?? 0 });
        onClose();
      }, 'Asset registered')}>Register</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Asset name" required value={f.name} onChange={(v) => up({ name: v })} className="sm:col-span-2" />
        <AccountField label="Asset account" value={f.assetAccountId} filter={(a) => a.subtype === 'FIXED_ASSET' && !/accumulated/i.test(a.name)} onChange={(v) => { const acc = `acc_${String(Number(v.replace('acc_', '')) + 5)}`; up({ assetAccountId: v, accumAccountId: acc }); }} />
        <AccountField label="Accumulated depreciation account" value={f.accumAccountId} filter={(a) => a.subtype === 'FIXED_ASSET' && /accumulated/i.test(a.name)} onChange={(v) => up({ accumAccountId: v })} />
        <AccountField label="Depreciation expense account" value={f.expenseAccountId} filter={(a) => a.type === 'EXPENSE'} onChange={(v) => up({ expenseAccountId: v })} />
        <TextField label="Purchase date" type="date" value={f.purchaseDate} onChange={(v) => up({ purchaseDate: v })} />
        <MoneyField label="Cost (excluding VAT)" value={f.cost} onChange={(v) => up({ cost: v })} />
        <MoneyField label="Residual value" value={f.residual} onChange={(v) => up({ residual: v })} />
        <SelectField label="Depreciation method" value={f.method} onChange={(v) => up({ method: v as FixedAsset['method'] })} options={[{ value: 'SL', label: 'Straight line' }, { value: 'DB', label: 'Reducing balance' }, { value: 'NONE', label: 'No depreciation' }]} />
        {f.method === 'SL' && <TextField label="Useful life (months)" type="number" min={1} value={f.lifeMonths} onChange={(v) => up({ lifeMonths: v })} />}
        {f.method === 'DB' && <TextField label="Annual rate (%)" type="number" min={1} max={100} value={f.rate} onChange={(v) => up({ rate: v })} />}
        <TextField label="Depreciation starts" type="date" value={f.depStart} onChange={(v) => up({ depStart: v })} />
        <MoneyField label="Depreciation brought forward" value={f.openingAccum} onChange={(v) => up({ openingAccum: v })} hint="Only for assets carried over from a previous system." />
      </div>
    </Modal>
  );
}

function DisposeModal({ asset, nbv, onClose }: { asset: FixedAsset; nbv: Pence; onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [date, setDate] = useState(today());
  const [proceeds, setProceeds] = useState<Pence | null>(0);
  const [bank, setBank] = useState('');
  const { run, busy } = useAction();
  const bankId = bank || banks?.[0]?.id;
  return (
    <Modal title={`Dispose of ${asset.name}`} onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-danger" disabled={busy} onClick={() => run(async () => { await disposeAsset(asset.id, date, proceeds ?? 0, (proceeds ?? 0) > 0 ? bankId : undefined); onClose(); }, 'Asset disposed')}>Dispose</button></>}>
      <p className="mb-3 text-sm text-ink-500">Depreciation is brought up to the previous month end, then cost and accumulated depreciation are removed and any gain or loss is posted. Current book value {fmtMoney(nbv)}.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Disposal date" type="date" value={date} onChange={setDate} />
        <MoneyField label="Sale proceeds (excluding VAT)" value={proceeds} onChange={setProceeds} />
        {(proceeds ?? 0) > 0 && <SelectField label="Received into" value={bankId} onChange={setBank} options={(banks ?? []).map((b) => ({ value: b.id, label: b.name }))} />}
      </div>
    </Modal>
  );
}
