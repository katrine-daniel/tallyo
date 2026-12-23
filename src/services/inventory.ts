import { db } from '../db/db';
import type { Item } from '../db/types';
import { uid } from '../lib/id';
import { audit } from '../ledger/audit';
import { compact, cr, dr, LedgerError, postJournal, systemAccounts } from '../ledger/engine';
import { tx } from './company';

/** Quantity on hand and total cost value of a tracked item (weighted average cost). */
export async function stockPosition(itemId: string): Promise<{ qty: number; value: number; avgCost: number }> {
  const moves = await db.stockMoves.where('itemId').equals(itemId).toArray();
  let qty = 0;
  let value = 0;
  for (const m of moves) { qty += m.qty; value += m.totalCost; }
  qty = Math.round(qty * 10000) / 10000;
  return { qty, value, avgCost: qty > 0 ? Math.round(value / qty) : 0 };
}

export async function allStockPositions(): Promise<Map<string, { qty: number; value: number }>> {
  const m = new Map<string, { qty: number; value: number }>();
  for (const s of await db.stockMoves.toArray()) {
    const p = m.get(s.itemId) ?? { qty: 0, value: 0 };
    p.qty = Math.round((p.qty + s.qty) * 10000) / 10000;
    p.value += s.totalCost;
    m.set(s.itemId, p);
  }
  return m;
}

/** Stocktake adjustment: set quantity on hand; the value change goes to cost of goods sold. */
export async function adjustStock(itemId: string, newQty: number, date: string, reason: string) {
  return tx(async () => {
    const item = await db.items.get(itemId);
    if (!item?.tracked) throw new LedgerError('Only tracked items can be adjusted');
    if (!Number.isFinite(newQty) || newQty < 0) throw new LedgerError('Quantity must be zero or more');
    const pos = await stockPosition(itemId);
    const delta = Math.round((newQty - pos.qty) * 10000) / 10000;
    if (delta === 0) throw new LedgerError('Quantity is unchanged');
    const unit = pos.qty > 0 ? pos.value / pos.qty : item.purchasePrice;
    const valueDelta = newQty === 0 ? -pos.value : Math.round(unit * delta);
    const sys = await systemAccounts();
    const j = await postJournal({
      date, narration: `Stock adjustment ${item.code}: ${reason}`, source: 'INVENTORY', sourceId: itemId,
      lines: compact([dr(sys.INVENTORY, valueDelta, { description: `${item.code} ${delta > 0 ? '+' : ''}${delta}` }), cr(sys.COGS, valueDelta, { description: 'Stock adjustment' })]),
    }, { quietAudit: true });
    await db.stockMoves.add({ id: uid('sm_'), itemId, date, qty: delta, totalCost: valueDelta, journalId: j.id, kind: 'ADJUST' });
    await audit('adjust', 'stock', itemId, `${item.code} to ${newQty} (${reason})`);
    return j;
  });
}

export async function saveItem(item: Omit<Item, 'id'> & { id?: string }): Promise<Item> {
  if (!item.code.trim() || !item.name.trim()) throw new LedgerError('Code and name are required');
  return tx(async () => {
    const clash = await db.items.where('code').equals(item.code.trim()).first();
    if (clash && clash.id !== item.id) throw new LedgerError(`Item code ${item.code} already exists`);
    if (item.id) {
      const prev = await db.items.get(item.id);
      if (prev?.tracked && !item.tracked && (await stockPosition(item.id)).qty !== 0) throw new LedgerError('Cannot stop tracking an item that still has stock');
    }
    const saved: Item = { ...item, id: item.id ?? uid('it_'), code: item.code.trim(), name: item.name.trim() };
    await db.items.put(saved);
    await audit(item.id ? 'update' : 'create', 'item', saved.id, saved.code);
    return saved;
  });
}
