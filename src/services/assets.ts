import { db } from '../db/db';
import type { FixedAsset } from '../db/types';
import { addMonths, endOfMonth, monthRange, startOfMonth } from '../lib/dates';
import { uid } from '../lib/id';
import { roundHalfAway, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { LedgerError, postJournal, systemAccounts, type DraftLine } from '../ledger/engine';
import { getSettings, nextDocNumber, tx } from './company';

/** Depreciation for one month given the net book value so far. */
export function monthlyDepreciation(a: Pick<FixedAsset, 'method' | 'cost' | 'residual' | 'lifeMonths' | 'rateBp'>, accumulated: Pence): Pence {
  const remaining = a.cost - a.residual - accumulated;
  if (remaining <= 0 || a.method === 'NONE') return 0;
  let amt = 0;
  if (a.method === 'SL') amt = roundHalfAway((a.cost - a.residual) / Math.max(1, a.lifeMonths ?? 36));
  else amt = roundHalfAway(((a.cost - accumulated) * (a.rateBp ?? 2500)) / 10000 / 12);
  return Math.min(Math.max(amt, 0), remaining);
}

export async function accumulatedFor(assetId: string, upTo?: string): Promise<Pence> {
  const a = await db.assets.get(assetId);
  const entries = await db.depreciation.where('assetId').equals(assetId).toArray();
  return (a?.openingAccum ?? 0) + entries.filter((e) => !upTo || e.periodEnd <= upTo).reduce((t, e) => t + e.amount, 0);
}

export async function lastDepreciatedTo(): Promise<string | undefined> {
  const all = await db.depreciation.orderBy('periodEnd').last();
  return all?.periodEnd;
}

export async function registerAsset(input: Omit<FixedAsset, 'id' | 'number' | 'status'>): Promise<FixedAsset> {
  if (!input.name.trim()) throw new LedgerError('Name the asset');
  if (input.cost <= 0) throw new LedgerError('Cost must be more than zero');
  if (input.residual < 0 || input.residual >= input.cost) throw new LedgerError('Residual value must be less than cost');
  if (input.method === 'SL' && !(input.lifeMonths && input.lifeMonths > 0)) throw new LedgerError('Enter the useful life');
  if (input.method === 'DB' && !(input.rateBp && input.rateBp > 0)) throw new LedgerError('Enter the depreciation rate');
  return tx(async () => {
    const a: FixedAsset = { ...input, id: uid('fa_'), number: await nextDocNumber('ASSET'), status: 'REGISTERED' };
    await db.assets.add(a);
    await audit('register', 'fixed asset', a.id, `${a.number} ${a.name}`);
    return a;
  });
}

/** Post monthly depreciation journals for all registered assets up to the end of the given month. */
export async function runDepreciation(toMonthEnd: string): Promise<number> {
  return tx(async () => {
    const s = await getSettings();
    const end = endOfMonth(toMonthEnd);
    const assets = (await db.assets.toArray()).filter((a) => a.method !== 'NONE');
    const existing = await db.depreciation.toArray();
    const done = new Set(existing.map((e) => `${e.assetId}|${e.periodEnd}`));
    const accum = new Map<string, Pence>();
    for (const a of assets) accum.set(a.id, a.openingAccum + existing.filter((e) => e.assetId === a.id).reduce((t, e) => t + e.amount, 0));
    const first = assets.reduce((m, a) => (a.depStart < m ? a.depStart : m), end);
    let posted = 0;
    for (const m of monthRange(startOfMonth(first), end)) {
      const pe = endOfMonth(m);
      if (s.lockDate && pe <= s.lockDate) continue;
      const lines: DraftLine[] = [];
      const entries: { assetId: string; amount: Pence }[] = [];
      for (const a of assets) {
        if (done.has(`${a.id}|${pe}`)) continue;
        if (startOfMonth(a.depStart) > m) continue;
        if (a.status === 'DISPOSED' && a.disposedDate && a.disposedDate <= pe) continue;
        const amt = monthlyDepreciation(a, accum.get(a.id) ?? 0);
        if (amt <= 0) continue;
        lines.push({ accountId: a.expenseAccountId, debit: amt, credit: 0, description: `${a.number} ${a.name}` });
        lines.push({ accountId: a.accumAccountId, debit: 0, credit: amt, description: `${a.number} ${a.name}` });
        entries.push({ assetId: a.id, amount: amt });
        accum.set(a.id, (accum.get(a.id) ?? 0) + amt);
      }
      if (!lines.length) continue;
      const j = await postJournal({ date: pe, narration: `Depreciation for ${pe.slice(0, 7)}`, source: 'DEPRECIATION', lines }, { quietAudit: true });
      for (const e of entries) await db.depreciation.add({ id: uid('dep_'), assetId: e.assetId, periodEnd: pe, amount: e.amount, journalId: j.id });
      posted++;
    }
    if (posted) await audit('run', 'depreciation', undefined, `${posted} month(s) to ${end}`);
    return posted;
  });
}

/** Dispose of an asset: depreciate to the previous month end, remove cost and accumulated depreciation, book gain or loss. */
export async function disposeAsset(assetId: string, date: string, proceeds: Pence, bankAccountId?: string) {
  return tx(async () => {
    const a = await db.assets.get(assetId);
    if (!a || a.status === 'DISPOSED') throw new LedgerError('Asset not found or already disposed');
    if (date < a.purchaseDate) throw new LedgerError('Disposal date is before purchase');
    if (proceeds > 0 && !bankAccountId) throw new LedgerError('Choose the bank account that received the proceeds');
    const prevMonthEnd = endOfMonth(addMonths(startOfMonth(date), -1));
    if (prevMonthEnd >= a.depStart) await runDepreciation(prevMonthEnd);
    const sys = await systemAccounts();
    const accum = await accumulatedFor(a.id);
    const nbv = a.cost - accum;
    const gainLoss = proceeds - nbv; // positive = gain (credit)
    const lines: DraftLine[] = [
      { accountId: a.accumAccountId, debit: accum, credit: 0, description: `${a.number} accumulated depreciation` },
      { accountId: a.assetAccountId, debit: 0, credit: a.cost, description: `${a.number} cost` },
    ];
    if (proceeds > 0) lines.push({ accountId: bankAccountId!, debit: proceeds, credit: 0, description: `Sale of ${a.name}` });
    if (gainLoss !== 0) lines.push({ accountId: sys.DISPOSAL_GAIN_LOSS, debit: gainLoss < 0 ? -gainLoss : 0, credit: gainLoss > 0 ? gainLoss : 0, description: gainLoss > 0 ? 'Gain on disposal' : 'Loss on disposal' });
    const j = await postJournal({ date, narration: `Disposal of ${a.number} ${a.name}`, source: 'ASSET', sourceId: a.id, lines: lines.filter((l) => l.debit || l.credit) }, { quietAudit: true });
    await db.assets.put({ ...a, status: 'DISPOSED', disposedDate: date, disposalProceeds: proceeds, disposalJournalId: j.id });
    await audit('dispose', 'fixed asset', a.id, `${a.number} proceeds ${(proceeds / 100).toFixed(2)}, ${gainLoss >= 0 ? 'gain' : 'loss'} ${(Math.abs(gainLoss) / 100).toFixed(2)}`);
    return { journal: j, gainLoss };
  });
}
