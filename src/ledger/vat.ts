import type { AmountsAre, DocLine, VatKind, VatRate } from '../db/types';
import type { ISODate } from '../lib/dates';
import { applyBp, mulQty, roundHalfAway, type Pence } from '../lib/money';

/**
 * UK VAT rates, effective-dated. The same code can have several rows; the one whose
 * [effectiveFrom, effectiveTo] range contains the transaction date applies.
 */
export const DEFAULT_VAT_RATES: VatRate[] = [
  { id: 'vr_s20_old', code: 'S20', name: 'Standard rate sales', kind: 'SALES', rateBp: 1750, effectiveFrom: '2000-01-01', effectiveTo: '2011-01-03' },
  { id: 'vr_s20', code: 'S20', name: 'Standard rate sales (20%)', kind: 'SALES', rateBp: 2000, effectiveFrom: '2011-01-04' },
  { id: 'vr_r5s', code: 'R5S', name: 'Reduced rate sales (5%)', kind: 'SALES', rateBp: 500, effectiveFrom: '2000-01-01' },
  { id: 'vr_zs', code: 'ZS', name: 'Zero rated sales', kind: 'SALES', rateBp: 0, effectiveFrom: '2000-01-01' },
  { id: 'vr_exs', code: 'EXS', name: 'Exempt sales', kind: 'SALES', rateBp: 0, effectiveFrom: '2000-01-01' },
  { id: 'vr_s20p_old', code: 'S20P', name: 'Standard rate purchases', kind: 'PURCHASE', rateBp: 1750, effectiveFrom: '2000-01-01', effectiveTo: '2011-01-03' },
  { id: 'vr_s20p', code: 'S20P', name: 'Standard rate purchases (20%)', kind: 'PURCHASE', rateBp: 2000, effectiveFrom: '2011-01-04' },
  { id: 'vr_r5p', code: 'R5P', name: 'Reduced rate purchases (5%)', kind: 'PURCHASE', rateBp: 500, effectiveFrom: '2000-01-01' },
  { id: 'vr_zp', code: 'ZP', name: 'Zero rated purchases', kind: 'PURCHASE', rateBp: 0, effectiveFrom: '2000-01-01' },
  { id: 'vr_exp', code: 'EXP', name: 'Exempt purchases', kind: 'PURCHASE', rateBp: 0, effectiveFrom: '2000-01-01' },
  { id: 'vr_novat', code: 'NOVAT', name: 'No VAT (outside scope)', kind: 'NONE', rateBp: 0, effectiveFrom: '2000-01-01' },
];

export class VatError extends Error {}

export function rateFor(rates: VatRate[], code: string, date: ISODate): VatRate {
  const match = rates.filter(
    (r) => r.code === code && r.effectiveFrom <= date && (!r.effectiveTo || date <= r.effectiveTo),
  );
  if (match.length === 0) throw new VatError(`No VAT rate "${code}" is effective on ${date}`);
  // If ranges overlap, the most recent start wins.
  return match.sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
}

/** Codes available on a date for a side (sales/purchases), deduplicated by code. */
export function codesFor(rates: VatRate[], kind: VatKind | 'ANY', date: ISODate): VatRate[] {
  const seen = new Map<string, VatRate>();
  for (const r of rates) {
    if (kind !== 'ANY' && r.kind !== kind && r.kind !== 'NONE') continue;
    if (r.effectiveFrom <= date && (!r.effectiveTo || date <= r.effectiveTo)) seen.set(r.code, r);
  }
  return [...seen.values()];
}

/** Split an amount into net and VAT. */
export function splitVat(amount: Pence, rateBp: number, amountsAre: AmountsAre): { net: Pence; vat: Pence } {
  if (amountsAre === 'NOTAX' || rateBp === 0) return { net: amount, vat: 0 };
  if (amountsAre === 'EXCLUSIVE') return { net: amount, vat: applyBp(amount, rateBp) };
  const vat = roundHalfAway((amount * rateBp) / (10000 + rateBp));
  return { net: amount - vat, vat };
}

export interface LineCalc { lineId: string; amount: Pence; net: Pence; vat: Pence; rateBp: number; kind: VatKind }

export function lineAmount(l: Pick<DocLine, 'qty' | 'unitPrice' | 'discountBp'>): Pence {
  const gross = mulQty(l.unitPrice, l.qty);
  return l.discountBp ? gross - applyBp(gross, l.discountBp) : gross;
}

/** Calculate all lines and totals of a document (VAT rounded per line). */
export function calcDoc(lines: DocLine[], amountsAre: AmountsAre, rates: VatRate[], date: ISODate) {
  const calcs: LineCalc[] = lines.map((l) => {
    const amount = lineAmount(l);
    const r = amountsAre === 'NOTAX' ? { rateBp: 0, kind: 'NONE' as VatKind } : rateFor(rates, l.taxCode, date);
    const { net, vat } = splitVat(amount, r.rateBp, amountsAre);
    return { lineId: l.id, amount, net, vat, rateBp: r.rateBp, kind: r.kind };
  });
  const net = calcs.reduce((a, c) => a + c.net, 0);
  const vat = calcs.reduce((a, c) => a + c.vat, 0);
  return { calcs, net, vat, total: net + vat };
}
