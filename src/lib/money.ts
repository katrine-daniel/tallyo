/**
 * Money helpers. All amounts are stored as integer pence (minor units).
 * Never do arithmetic on floats for stored values: convert at the edges only.
 */

export type Pence = number;

export function assertPence(n: number, label = 'amount'): void {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be an integer number of pence (got ${n})`);
}

/** Round half away from zero to an integer. */
export function roundHalfAway(x: number): number {
  // Guard against binary noise like 2.4999999999 when the true value is 2.5
  const r = Math.round(Math.abs(x) * 1e6) / 1e6;
  return Math.sign(x) * Math.floor(r + 0.5);
}

/** Parse a user-entered amount ("1,234.56", "£12", "-3.5") into pence. Returns null when invalid. */
export function parseMoney(input: string | number | null | undefined): Pence | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? roundHalfAway(input * 100) : null;
  let s = input.trim().replace(/[£$€,\s]/g, '');
  if (s === '') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d*(\.\d{0,})?$/.test(s) || s === '.') return null;
  const [whole, frac = ''] = s.split('.');
  const fracPadded = (frac + '000').slice(0, 3);
  let p = parseInt(whole || '0', 10) * 100 + parseInt(fracPadded.slice(0, 2), 10);
  if (parseInt(fracPadded[2], 10) >= 5) p += 1;
  return neg ? -p : p;
}

const fmtCache = new Map<string, Intl.NumberFormat>();
function nf(currency: string, plain: boolean): Intl.NumberFormat {
  const key = currency + (plain ? ':p' : '');
  let f = fmtCache.get(key);
  if (!f) {
    f = plain
      ? new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: 2 });
    fmtCache.set(key, f);
  }
  return f;
}

/** Format pence as currency, e.g. 123456 -> "£1,234.56". */
export function fmtMoney(p: Pence, currency = 'GBP'): string {
  return nf(currency, false).format(p / 100);
}

/** Format pence without symbol, e.g. 123456 -> "1,234.56". Negative shown with minus. */
export function fmtPlain(p: Pence): string {
  return nf('GBP', true).format(p / 100);
}

/** For inputs: 123456 -> "1234.56" */
export function toInput(p: Pence | null | undefined): string {
  if (p === null || p === undefined) return '';
  const neg = p < 0;
  const a = Math.abs(p);
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

export function sum(values: Pence[]): Pence {
  let t = 0;
  for (const v of values) t += v;
  return t;
}

/** Multiply a pence amount by a quantity (may be fractional, e.g. 1.5 hours) and round to pence. */
export function mulQty(unitPence: Pence, qty: number): Pence {
  return roundHalfAway(unitPence * qty);
}

/** Apply a percentage expressed in basis points (2000 = 20%). */
export function applyBp(p: Pence, bp: number): Pence {
  return roundHalfAway((p * bp) / 10000);
}

/** Split a total into parts proportional to weights, distributing rounding so parts sum exactly to total. */
export function allocate(total: Pence, weights: number[]): Pence[] {
  const wsum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0) return [];
  if (wsum === 0) {
    const out = weights.map(() => 0);
    out[0] = total;
    return out;
  }
  const raw = weights.map((w) => (total * w) / wsum);
  const floored = raw.map((r) => Math.trunc(r));
  let remainder = total - floored.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: Math.abs(r - Math.trunc(r)) }))
    .sort((a, b) => b.frac - a.frac);
  const step = Math.sign(remainder);
  let k = 0;
  while (remainder !== 0) {
    floored[order[k % order.length].i] += step;
    remainder -= step;
    k++;
  }
  return floored;
}

/** Convert a foreign-currency pence amount to base pence using rate = base units per 1 foreign unit. */
export function toBase(foreignPence: Pence, rate: number): Pence {
  return roundHalfAway(foreignPence * rate);
}
