/**
 * Financial reports. Every figure here is derived from journal lines only.
 * These functions are pure so they can be tested without a database.
 */
import type { Account, AccountSubtype, Doc, Journal, JournalLine, VatKind } from '../db/types';
import { addDays, diffDays, type ISODate } from '../lib/dates';
import type { Pence } from '../lib/money';

export interface Bal { debit: Pence; credit: Pence; net: Pence } // net = debit - credit

export function balances(lines: JournalLine[], opts: { from?: ISODate; to?: ISODate; excludeClosing?: boolean } = {}): Map<string, Bal> {
  const m = new Map<string, Bal>();
  for (const l of lines) {
    if (opts.from && l.date < opts.from) continue;
    if (opts.to && l.date > opts.to) continue;
    if (opts.excludeClosing && l.isClosing) continue;
    let b = m.get(l.accountId);
    if (!b) { b = { debit: 0, credit: 0, net: 0 }; m.set(l.accountId, b); }
    b.debit += l.debit;
    b.credit += l.credit;
    b.net += l.debit - l.credit;
  }
  return m;
}

export function accountBalance(lines: JournalLine[], accountId: string, to?: ISODate, from?: ISODate): Pence {
  let n = 0;
  for (const l of lines) {
    if (l.accountId !== accountId) continue;
    if (to && l.date > to) continue;
    if (from && l.date < from) continue;
    n += l.debit - l.credit;
  }
  return n;
}

const sortAcc = (a: Account, b: Account) => a.code.localeCompare(b.code, undefined, { numeric: true });

/* ---------------- Trial balance ---------------- */

export interface TBRow { account: Account; debit: Pence; credit: Pence }
export function trialBalance(accounts: Account[], lines: JournalLine[], asAt: ISODate) {
  const b = balances(lines, { to: asAt });
  const rows: TBRow[] = [];
  for (const a of [...accounts].sort(sortAcc)) {
    const bal = b.get(a.id);
    if (!bal || bal.net === 0) continue;
    rows.push({ account: a, debit: bal.net > 0 ? bal.net : 0, credit: bal.net < 0 ? -bal.net : 0 });
  }
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

/* ---------------- Profit and loss ---------------- */

export interface ReportRow { account: Account; amount: Pence }
export interface Section { key: string; title: string; rows: ReportRow[]; total: Pence }

function section(key: string, title: string, accounts: Account[], subtypes: AccountSubtype[], b: Map<string, Bal>, sign: 1 | -1): Section {
  const rows: ReportRow[] = [];
  for (const a of accounts.filter((x) => subtypes.includes(x.subtype)).sort(sortAcc)) {
    const v = (b.get(a.id)?.net ?? 0) * sign;
    if (v !== 0) rows.push({ account: a, amount: v });
  }
  return { key, title, rows, total: rows.reduce((s, r) => s + r.amount, 0) };
}

export function profitAndLoss(accounts: Account[], lines: JournalLine[], from: ISODate, to: ISODate) {
  const b = balances(lines, { from, to, excludeClosing: true });
  const income = section('income', 'Trading income', accounts, ['SALES'], b, -1);
  const cos = section('cos', 'Cost of sales', accounts, ['DIRECT_COSTS'], b, 1);
  const otherIncome = section('other', 'Other income', accounts, ['OTHER_INCOME'], b, -1);
  const overheads = section('overheads', 'Operating expenses', accounts, ['OVERHEADS', 'DEPRECIATION'], b, 1);
  const grossProfit = income.total - cos.total;
  const netProfit = grossProfit + otherIncome.total - overheads.total;
  return { income, cos, grossProfit, otherIncome, overheads, netProfit };
}

/** Net profit including closing entries (used for equity in the balance sheet). */
function plNet(lines: JournalLine[], accById: Map<string, Account>, from: ISODate | undefined, to: ISODate): Pence {
  let n = 0;
  for (const l of lines) {
    if (l.date > to) continue;
    if (from && l.date < from) continue;
    const a = accById.get(l.accountId);
    if (a && (a.type === 'REVENUE' || a.type === 'EXPENSE')) n += l.credit - l.debit;
  }
  return n;
}

/* ---------------- Balance sheet ---------------- */

export function balanceSheet(accounts: Account[], lines: JournalLine[], asAt: ISODate, fyStart: ISODate) {
  const b = balances(lines, { to: asAt });
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const bank = section('bank', 'Bank', accounts, ['BANK'], b, 1);
  const current = section('current', 'Current assets', accounts, ['CURRENT_ASSET', 'INVENTORY'], b, 1);
  const fixed = section('fixed', 'Fixed assets', accounts, ['FIXED_ASSET'], b, 1);
  const noncurrentAssets = section('nca', 'Non-current assets', accounts, ['NONCURRENT_ASSET'], b, 1);
  const currentLiab = section('cl', 'Current liabilities', accounts, ['CURRENT_LIABILITY'], b, -1);
  const longLiab = section('ncl', 'Non-current liabilities', accounts, ['NONCURRENT_LIABILITY'], b, -1);
  const equityAccounts = section('equity', 'Equity', accounts, ['EQUITY'], b, -1);

  const priorEarnings = plNet(lines, accById, undefined, addDays(fyStart, -1));
  const currentEarnings = plNet(lines, accById, fyStart, asAt);
  const retained = accounts.find((a) => a.system === 'RETAINED');
  const eqRows = equityAccounts.rows.filter((r) => r.account.id !== retained?.id);
  const retainedTotal = (retained ? -(b.get(retained.id)?.net ?? 0) : 0) + priorEarnings;
  const equityRows: { label: string; amount: Pence; accountId?: string }[] = [
    ...eqRows.map((r) => ({ label: `${r.account.name}`, amount: r.amount, accountId: r.account.id })),
    { label: 'Retained earnings', amount: retainedTotal, accountId: retained?.id },
    { label: 'Current year earnings', amount: currentEarnings },
  ];
  const totalEquity = equityRows.reduce((s, r) => s + r.amount, 0);
  const totalAssets = bank.total + current.total + fixed.total + noncurrentAssets.total;
  const totalLiabilities = currentLiab.total + longLiab.total;
  return {
    bank, current, fixed, noncurrentAssets, currentLiab, longLiab, equityRows, totalEquity, totalAssets, totalLiabilities,
    netAssets: totalAssets - totalLiabilities,
    balanced: totalAssets === totalLiabilities + totalEquity,
  };
}

/* ---------------- General ledger ---------------- */

export interface GLEntry { line: JournalLine; journal?: Journal; balance: Pence }
export function generalLedger(accounts: Account[], lines: JournalLine[], journals: Map<string, Journal>, from: ISODate, to: ISODate, accountId?: string) {
  const out: { account: Account; opening: Pence; entries: GLEntry[]; closing: Pence; debit: Pence; credit: Pence }[] = [];
  const byAcc = new Map<string, JournalLine[]>();
  for (const l of lines) {
    if (accountId && l.accountId !== accountId) continue;
    if (l.date > to) continue;
    const arr = byAcc.get(l.accountId) ?? [];
    arr.push(l);
    byAcc.set(l.accountId, arr);
  }
  for (const a of [...accounts].sort(sortAcc)) {
    const ls = byAcc.get(a.id);
    if (!ls) continue;
    const plAcc = a.type === 'REVENUE' || a.type === 'EXPENSE';
    let opening = 0;
    const inRange: JournalLine[] = [];
    for (const l of ls) {
      if (l.date < from) { if (!plAcc) opening += l.debit - l.credit; } else inRange.push(l);
    }
    inRange.sort((x, y) => (x.date === y.date ? (journals.get(x.journalId)?.number ?? '').localeCompare(journals.get(y.journalId)?.number ?? '') : x.date < y.date ? -1 : 1));
    let bal = opening;
    let debit = 0;
    let credit = 0;
    const entries = inRange.map((l) => { bal += l.debit - l.credit; debit += l.debit; credit += l.credit; return { line: l, journal: journals.get(l.journalId), balance: bal }; });
    if (entries.length === 0 && opening === 0) continue;
    out.push({ account: a, opening, entries, closing: bal, debit, credit });
  }
  return out;
}

/* ---------------- Cash flow (direct method from bank lines) ---------------- */

export function cashFlow(accounts: Account[], lines: JournalLine[], from: ISODate, to: ISODate) {
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const isBank = (id: string) => accById.get(id)?.subtype === 'BANK';
  let opening = 0;
  let closing = 0;
  const byJournal = new Map<string, JournalLine[]>();
  for (const l of lines) {
    if (l.date > to) continue;
    if (isBank(l.accountId)) {
      closing += l.debit - l.credit;
      if (l.date < from) opening += l.debit - l.credit;
    }
    if (l.date >= from) {
      const arr = byJournal.get(l.journalId) ?? [];
      arr.push(l);
      byJournal.set(l.journalId, arr);
    }
  }
  const contra = new Map<string, Pence>();
  for (const ls of byJournal.values()) {
    const bankNet = ls.filter((l) => isBank(l.accountId)).reduce((s, l) => s + l.debit - l.credit, 0);
    if (bankNet === 0) continue;
    const others = ls.filter((l) => !isBank(l.accountId));
    const otherTotal = others.reduce((s, l) => s + (l.credit - l.debit), 0);
    if (otherTotal === 0) continue;
    // allocate the bank movement across non-bank lines in proportion to their amounts
    let allocated = 0;
    others.forEach((l, i) => {
      const share = i === others.length - 1 ? bankNet - allocated : Math.round((bankNet * (l.credit - l.debit)) / otherTotal);
      allocated += share;
      contra.set(l.accountId, (contra.get(l.accountId) ?? 0) + share);
    });
  }
  const classify = (a: Account): 'operating' | 'investing' | 'financing' => {
    if (a.subtype === 'FIXED_ASSET' || a.subtype === 'NONCURRENT_ASSET' || a.system === 'DISPOSAL_GAIN_LOSS') return 'investing';
    if (a.subtype === 'EQUITY' || a.subtype === 'NONCURRENT_LIABILITY' || /loan/i.test(a.name)) return 'financing';
    return 'operating';
  };
  const label = (a: Account) => {
    switch (a.system) {
      case 'AR': return 'Receipts from customers';
      case 'AP': return 'Payments to suppliers';
      case 'NET_WAGES': return 'Wages paid to employees';
      case 'PAYE_LIABILITY': return 'PAYE and NI paid to HMRC';
      case 'VAT': return 'VAT paid / received';
      default: return a.name;
    }
  };
  const sections = { operating: new Map<string, Pence>(), investing: new Map<string, Pence>(), financing: new Map<string, Pence>() };
  for (const [accId, amt] of contra) {
    const a = accById.get(accId);
    if (!a || amt === 0) continue;
    const m = sections[classify(a)];
    m.set(label(a), (m.get(label(a)) ?? 0) + amt);
  }
  const toRows = (m: Map<string, Pence>) => [...m.entries()].map(([label, amount]) => ({ label, amount })).sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount));
  const operating = toRows(sections.operating);
  const investing = toRows(sections.investing);
  const financing = toRows(sections.financing);
  const t = (r: { amount: Pence }[]) => r.reduce((s, x) => s + x.amount, 0);
  const net = t(operating) + t(investing) + t(financing);
  return { opening, closing, operating, investing, financing, totals: { operating: t(operating), investing: t(investing), financing: t(financing) }, net, reconciles: opening + net === closing };
}

/* ---------------- Aged receivables / payables ---------------- */

export const AGE_BUCKETS = ['Current', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days'] as const;
export interface AgedDoc { docId: string; number: string; date: ISODate; dueDate: ISODate; outstanding: Pence; bucket: number }
export interface AgedContact { contactId: string; buckets: Pence[]; total: Pence; docs: AgedDoc[] }

export function aged(kind: 'AR' | 'AP', controlAccountId: string, lines: JournalLine[], docs: Map<string, Doc>, asAt: ISODate) {
  const sign = kind === 'AR' ? 1 : -1;
  const groups = new Map<string, { contactId: string; amount: Pence; firstDate: ISODate }>();
  let control = 0;
  for (const l of lines) {
    if (l.accountId !== controlAccountId || l.date > asAt) continue;
    const amt = (l.debit - l.credit) * sign;
    control += amt;
    const key = l.docId ?? `j:${l.journalId}`;
    const g = groups.get(key) ?? { contactId: l.contactId ?? 'unknown', amount: 0, firstDate: l.date };
    g.amount += amt;
    if (l.date < g.firstDate) g.firstDate = l.date;
    groups.set(key, g);
  }
  const byContact = new Map<string, AgedContact>();
  for (const [key, g] of groups) {
    if (g.amount === 0) continue;
    const doc = docs.get(key);
    const due = doc?.dueDate ?? doc?.date ?? g.firstDate;
    const days = diffDays(asAt, due);
    const bucket = days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    const c = byContact.get(g.contactId) ?? { contactId: g.contactId, buckets: [0, 0, 0, 0, 0], total: 0, docs: [] };
    c.buckets[bucket] += g.amount;
    c.total += g.amount;
    c.docs.push({ docId: key, number: doc?.number ?? (key.startsWith('j:') ? 'Unallocated' : 'Payment on account'), date: doc?.date ?? g.firstDate, dueDate: due, outstanding: g.amount, bucket });
    byContact.set(g.contactId, c);
  }
  const contacts = [...byContact.values()].sort((a, b) => b.total - a.total);
  const totals = [0, 1, 2, 3, 4].map((i) => contacts.reduce((s, c) => s + c.buckets[i], 0));
  const total = totals.reduce((a, b) => a + b, 0);
  return { contacts, totals, total, control, matchesControl: total === control };
}

/** Outstanding amount (base currency) per document on a control account. */
export function outstandingByDoc(controlAccountId: string, lines: JournalLine[], sign: 1 | -1): Map<string, Pence> {
  const m = new Map<string, Pence>();
  for (const l of lines) {
    if (l.accountId !== controlAccountId || !l.docId) continue;
    m.set(l.docId, (m.get(l.docId) ?? 0) + (l.debit - l.credit) * sign);
  }
  return m;
}

/** Outstanding in document currency (uses fxAmount when present). */
export function outstandingFxByDoc(controlAccountId: string, lines: JournalLine[], sign: 1 | -1): Map<string, Pence> {
  const m = new Map<string, Pence>();
  for (const l of lines) {
    if (l.accountId !== controlAccountId || !l.docId) continue;
    const v = l.fxAmount !== undefined ? l.fxAmount : l.debit - l.credit;
    m.set(l.docId, (m.get(l.docId) ?? 0) + v * sign);
  }
  return m;
}

/* ---------------- VAT return (boxes 1-9) ---------------- */

export type VatBoxes = Record<'1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9', Pence>;

/** Whole pounds, truncated toward zero (HMRC boxes 6-9). */
const wholePounds = (p: Pence) => Math.trunc(p / 100) * 100;

export function vatReturn(lines: JournalLine[], kindOf: (code: string) => VatKind | undefined, from: ISODate, to: ISODate) {
  let b1 = 0, b4 = 0, b6 = 0, b7 = 0;
  const included: JournalLine[] = [];
  for (const l of lines) {
    if (l.date < from || l.date > to || !l.taxCode || l.isClosing) continue;
    const kind = kindOf(l.taxCode);
    if (!kind || kind === 'NONE') continue;
    included.push(l);
    if (l.vatLine) {
      if (kind === 'SALES') b1 += l.credit - l.debit; else b4 += l.debit - l.credit;
    } else {
      if (kind === 'SALES') b6 += l.credit - l.debit; else b7 += l.debit - l.credit;
    }
  }
  const boxes: VatBoxes = { 1: b1, 2: 0, 3: b1, 4: b4, 5: b1 - b4, 6: wholePounds(b6), 7: wholePounds(b7), 8: 0, 9: 0 };
  return { boxes, included, exact: { b6, b7 } };
}

/* ---------------- Monthly P&L (budgets, charts) ---------------- */

export function monthlyByAccount(lines: JournalLine[], accounts: Account[], months: ISODate[]) {
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const idx = new Map(months.map((m, i) => [m.slice(0, 7), i]));
  const out = new Map<string, Pence[]>();
  for (const l of lines) {
    if (l.isClosing) continue;
    const i = idx.get(l.date.slice(0, 7));
    if (i === undefined) continue;
    const a = accById.get(l.accountId);
    if (!a || (a.type !== 'REVENUE' && a.type !== 'EXPENSE')) continue;
    const arr = out.get(a.id) ?? months.map(() => 0);
    arr[i] += a.type === 'REVENUE' ? l.credit - l.debit : l.debit - l.credit;
    out.set(a.id, arr);
  }
  return out;
}
