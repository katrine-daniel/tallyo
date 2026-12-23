import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Item } from '../db/types';
import { today } from '../lib/dates';
import { adjustStock, allStockPositions, saveItem } from '../services/inventory';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { AccountField, Badge, Card, DataTable, Empty, Field, Modal, Money, MoneyField, PageHeader, Stat, TaxSelect, TextField } from '../ui/kit';
import { fmtMoney } from '../lib/money';

export default function Products() {
  const items = useLiveQuery(() => db.items.orderBy('code').toArray(), []);
  const stock = useLiveQuery(allStockPositions, []);
  const [params] = useSearchParams();
  const [edit, setEdit] = useState<Partial<Item> | null>(null);
  const [adjust, setAdjust] = useState<Item | null>(null);
  const { can } = useApp();
  useEffect(() => {
    const id = params.get('item');
    if (id && items) { const it = items.find((i) => i.id === id); if (it) setEdit(it); }
  }, [params, items]);
  const tracked = (items ?? []).filter((i) => i.tracked);
  const value = tracked.reduce((a, i) => a + (stock?.get(i.id)?.value ?? 0), 0);
  const low = tracked.filter((i) => (stock?.get(i.id)?.qty ?? 0) <= (i.reorderLevel ?? 0)).length;
  return (
    <div>
      <PageHeader title="Products & stock" subtitle="Things you buy and sell. Tracked items keep a stock count and post cost of goods sold at average cost."
        actions={can('sales') && <button className="btn-primary" onClick={() => setEdit({ sells: true, buys: false, tracked: false, salePrice: 0, purchasePrice: 0, saleTaxCode: 'S20', purchaseTaxCode: 'S20P', saleAccountId: 'acc_4000', purchaseAccountId: 'acc_5010' })}><Icon name="plus" className="h-4 w-4" />New product</button>} />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Products" value={items?.length ?? '…'} />
        <Stat label="Stock value (cost)" value={fmtMoney(value)} />
        <Stat label="At or below reorder level" value={low} tone={low ? 'bad' : 'default'} />
      </div>
      <div className="card">
        <DataTable rows={items} rowKey={(i) => i.id} onRowClick={can('sales') ? (i) => setEdit(i) : undefined} search={(i) => `${i.code} ${i.name}`}
          empty={<Empty icon="box" title="No products" body="Products speed up invoicing and let you track stock." />}
          columns={[
            { key: 'code', header: 'Code', sort: (i) => i.code, render: (i) => <span className="font-mono text-xs">{i.code}</span> },
            { key: 'name', header: 'Name', sort: (i) => i.name, render: (i) => <div><div className="font-medium">{i.name}</div>{i.tracked && <Badge status="SENT" label="Tracked" />}</div> },
            { key: 'sale', header: 'Sale price', align: 'right', sort: (i) => i.salePrice, render: (i) => i.sells ? <Money p={i.salePrice} /> : '' },
            { key: 'cost', header: 'Cost', align: 'right', hideSm: true, render: (i) => i.buys ? <Money p={i.purchasePrice} /> : '' },
            { key: 'qty', header: 'On hand', align: 'right', sort: (i) => stock?.get(i.id)?.qty ?? 0, render: (i) => i.tracked ? <span className={(stock?.get(i.id)?.qty ?? 0) <= (i.reorderLevel ?? 0) ? 'font-semibold text-coral-600' : ''}>{stock?.get(i.id)?.qty ?? 0}</span> : '' },
            { key: 'value', header: 'Stock value', align: 'right', hideSm: true, render: (i) => i.tracked ? <Money p={stock?.get(i.id)?.value ?? 0} /> : '' },
            { key: 'act', header: '', render: (i) => i.tracked && can('purchases') ? <button className="btn-ghost px-2 py-1 text-xs" onClick={(e) => { e.stopPropagation(); setAdjust(i); }}>Adjust</button> : null },
          ]} />
      </div>
      {edit && <ItemModal item={edit} onClose={() => setEdit(null)} />}
      {adjust && <AdjustModal item={adjust} current={stock?.get(adjust.id)?.qty ?? 0} onClose={() => setAdjust(null)} />}
    </div>
  );
}

function ItemModal({ item, onClose }: { item: Partial<Item>; onClose: () => void }) {
  const [i, setI] = useState(item);
  const { run, busy } = useAction();
  const set = <K extends keyof Item>(k: K, v: Item[K]) => setI((x) => ({ ...x, [k]: v }));
  return (
    <Modal title={item.id ? `Edit ${item.code}` : 'New product'} onClose={onClose} wide footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy} onClick={() => run(async () => { await saveItem({ ...(i as Item), code: i.code ?? '', name: i.name ?? '' }); onClose(); }, 'Product saved')}>Save</button>
    </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Code" required value={i.code} onChange={(v) => set('code', v)} />
        <TextField label="Name" required value={i.name} onChange={(v) => set('name', v)} />
        <TextField label="Description" value={i.description} onChange={(v) => set('description', v)} className="sm:col-span-2" />
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!i.tracked} onChange={(e) => setI({ ...i, tracked: e.target.checked, buys: e.target.checked || i.buys })} />Track stock for this item (inventory)</label>
        <fieldset className="space-y-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
          <legend className="px-1 text-sm font-semibold"><label className="flex items-center gap-2"><input type="checkbox" checked={!!i.sells} onChange={(e) => set('sells', e.target.checked)} />I sell this</label></legend>
          <MoneyField label="Sale price (ex VAT)" value={i.salePrice} onChange={(p) => set('salePrice', p ?? 0)} />
          <AccountField label="Sales account" value={i.saleAccountId} onChange={(v) => set('saleAccountId', v)} filter={(a) => a.type === 'REVENUE'} />
          <Field label="VAT"><TaxSelect kind="SALES" date={today()} value={i.saleTaxCode} onChange={(v) => set('saleTaxCode', v)} /></Field>
        </fieldset>
        <fieldset className="space-y-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
          <legend className="px-1 text-sm font-semibold"><label className="flex items-center gap-2"><input type="checkbox" checked={!!i.buys} onChange={(e) => set('buys', e.target.checked)} />I buy this</label></legend>
          <MoneyField label="Purchase price (ex VAT)" value={i.purchasePrice} onChange={(p) => set('purchasePrice', p ?? 0)} />
          <AccountField label={i.tracked ? 'Purchases post to Stock' : 'Purchase account'} value={i.purchaseAccountId} onChange={(v) => set('purchaseAccountId', v)} filter={(a) => a.type === 'EXPENSE' || a.subtype === 'INVENTORY'} />
          <Field label="VAT"><TaxSelect kind="PURCHASE" date={today()} value={i.purchaseTaxCode} onChange={(v) => set('purchaseTaxCode', v)} /></Field>
        </fieldset>
        {i.tracked && <TextField label="Reorder level" type="number" min={0} value={i.reorderLevel} onChange={(v) => set('reorderLevel', Number(v) || 0)} />}
        {i.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!i.archived} onChange={(e) => set('archived', e.target.checked)} />Archived</label>}
      </div>
    </Modal>
  );
}

function AdjustModal({ item, current, onClose }: { item: Item; current: number; onClose: () => void }) {
  const [qty, setQty] = useState(String(current));
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('Stocktake');
  const { run, busy } = useAction();
  return (
    <Modal title={`Adjust stock: ${item.name}`} onClose={onClose} footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy} onClick={() => run(async () => { await adjustStock(item.id, Number(qty), date, reason); onClose(); }, 'Stock adjusted and journal posted')}>Post adjustment</button>
    </>}>
      <p className="mb-3 text-sm text-ink-500">Currently {current} on hand. The value difference at average cost is posted between Stock and Cost of goods sold.</p>
      <Card padded>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="New quantity on hand" type="number" min={0} value={qty} onChange={setQty} />
          <TextField label="Date" type="date" value={date} onChange={setDate} />
          <TextField label="Reason" value={reason} onChange={setReason} className="sm:col-span-2" />
        </div>
      </Card>
    </Modal>
  );
}
