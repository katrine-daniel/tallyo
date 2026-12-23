/** Expenses, manual journals, opening balances, VAT returns and year-end close. */
import { db } from '../db/db';
import type { Contact, Expense, VatReturn } from '../db/types';
import { addDays, addMonths, financialYear, today } from '../lib/dates';
import { uid } from '../lib/id';
import type { Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { LedgerError, postJournal, reverseJournal, systemAccounts, type DraftLine } from '../ledger/engine';
import { balances, vatReturn as calcVatReturn } from '../ledger/reports';
import { rateFor, splitVat } from '../ledger/vat';
import { getSettings, tx, updateSettings } from './company';
import { demoHmrc } from './providers';

/* ---------------- Contacts ---------------- */

export async function saveContact(c: Omit<Contact, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): Promise<Contact> {
  if (!c.name.trim()) throw new LedgerError('Contact name is required');
  if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw new LedgerError('Email address looks wrong');
  const saved: Contact = { ...c, name: c.name.trim(), id: c.id ?? uid('c_'), createdAt: c.createdAt ?? new Date().toISOString() };
  await db.contacts.put(saved);
  await audit(c.id ? 'update' : 'create', 'contact', saved.id, saved.name);
  return saved;
}

/* ---------------- Expenses (receipts) ---------------- */

export interface ExpenseInput {
  date: string; payee: string; contactId?: string; description: string; accountId: string; taxCode: string; total: Pence;
  paidFrom: string; claimant?: string; receiptId?: string; projectId?: string;
}

export async function recordExpense(input: ExpenseInput): Promise<Expense> {
  if (!input.payee.trim()) throw new LedgerError('Who was paid?');
  if (!input.accountId) throw new LedgerError('Choose an expense account');
  if (!Number.isSafeInteger(input.total) || input.total <= 0) throw new LedgerError('Enter the total paid');
  return tx(async () => {
    const sys = await systemAccounts();
    const rates = await db.vatRates.toArray();
    const r = rateFor(rates, input.taxCode, input.date);
    const { net, vat } = splitVat(input.total, r.rateBp, 'INCLUSIVE');
    const meta = { contactId: input.contactId, taxCode: input.taxCode, description: input.description, projectId: input.projectId };
    const lines: DraftLine[] = [
      { accountId: input.accountId, debit: net, credit: 0, ...meta },
      ...(vat ? [{ accountId: sys.VAT, debit: vat, credit: 0, ...meta, vatLine: true }] : []),
      { accountId: input.paidFrom, debit: 0, credit: input.total, contactId: input.contactId, description: `${input.payee}: ${input.description}` },
    ];
    const id = uid('e_');
    const j = await postJournal({ date: input.date, narration: `Expense: ${input.payee} - ${input.description}`, source: 'EXPENSE', sourceId: id, lines }, { quietAudit: true });
    const e: Expense = { id, ...input, journalId: j.id, status: 'POSTED' };
    await db.expenses.add(e);
    if (input.receiptId) {
      const f = await db.files.get(input.receiptId);
      if (f) await db.files.put({ ...f, linkedType: 'expense', linkedId: id });
    }
    await audit('create', 'expense', id, `${input.payee} ${(input.total / 100).toFixed(2)}`);
    return e;
  });
}

export async function voidExpense(id: string) {
  await tx(async () => {
    const e = await db.expenses.get(id);
    if (!e || e.status === 'VOIDED') throw new LedgerError('Expense not found or already voided');
    const bankLine = (await db.lines.where('journalId').equals(e.journalId).toArray()).find((l) => l.accountId === e.paidFrom);
    if (bankLine && (await db.statementLines.filter((s) => s.matchedLineIds.includes(bankLine.id)).count())) throw new LedgerError('Undo the bank reconciliation first');
    await reverseJournal(e.journalId, undefined, 'expense voided');
    await db.expenses.put({ ...e, status: 'VOIDED' });
  });
}

/* ---------------- Manual journals ---------------- */

export interface ManualLine { accountId: string; debit: Pence; credit: Pence; description?: string; taxCode?: string; contactId?: string; projectId?: string }

export async function postManualJournal(input: { date: string; narration: string; lines: ManualLine[]; autoReverseDate?: string }) {
  return tx(async () => {
    const sys = await systemAccounts();
    const rates = await db.vatRates.toArray();
    const lines: DraftLine[] = [];
    for (const l of input.lines) {
      if (!l.accountId && !l.debit && !l.credit) continue;
      if (sys.AR === l.accountId || sys.AP === l.accountId) {
        if (!l.contactId) throw new LedgerError('Journals to debtors or creditors control need a contact');
      }
      lines.push({ accountId: l.accountId, debit: l.debit, credit: l.credit, description: l.description, contactId: l.contactId, projectId: l.projectId, taxCode: l.taxCode && l.taxCode !== 'NOVAT' ? l.taxCode : undefined });
      // VAT on a journal line: the entered amount is net; VAT is posted to the VAT control account
      if (l.taxCode && l.taxCode !== 'NOVAT') {
        const r = rateFor(rates, l.taxCode, input.date);
        const vat = splitVat(l.debit || l.credit, r.rateBp, 'EXCLUSIVE').vat;
        if (vat) {
          lines.push({ accountId: sys.VAT, debit: l.debit ? vat : 0, credit: l.credit ? vat : 0, taxCode: l.taxCode, vatLine: true, description: `VAT on ${l.description ?? 'journal line'}` });
        }
      }
    }
    const j = await postJournal({ date: input.date, narration: input.narration, source: 'MANUAL', lines });
    if (input.autoReverseDate) {
      if (input.autoReverseDate <= input.date) throw new LedgerError('Auto-reversal date must be after the journal date');
      await reverseJournal(j.id, input.autoReverseDate, 'automatic reversal');
    }
    return j;
  });
}

/* ---------------- Opening balances ---------------- */

export async function postOpeningBalances(entries: { accountId: string; debit: Pence; credit: Pence }[]) {
  return tx(async () => {
    const s = await getSettings();
    const sys = await systemAccounts();
    const existing = await db.journals.where('source').equals('OPENING').toArray();
    const reversed = new Set((await db.journals.where('reversesId').anyOf(existing.map((e) => e.id)).toArray()).map((r) => r.reversesId));
    const live = existing.filter((e) => !reversed.has(e.id));
    for (const e of live) await reverseJournal(e.id, undefined, 'opening balances re-entered');
    const lines: DraftLine[] = entries.filter((e) => e.debit || e.credit).map((e) => ({ accountId: e.accountId, debit: e.debit, credit: e.credit, description: 'Opening balance' }));
    if (lines.length === 0) return null;
    const diff = lines.reduce((t, l) => t + l.debit - l.credit, 0);
    if (diff !== 0) lines.push({ accountId: sys.OPENING_BAL, debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0, description: 'Opening balance difference' });
    return postJournal({ date: addDays(s.conversionDate, -1), narration: 'Opening balances at conversion date', source: 'OPENING', lines });
  });
}

/* ---------------- VAT ---------------- */

export interface VatPeriod { start: string; end: string; due: string; ret?: VatReturn }

export async function vatPeriods(): Promise<VatPeriod[]> {
  const s = await getSettings();
  if (!s.vatRegistered) return [];
  const returns = await db.vatReturns.toArray();
  const out: VatPeriod[] = [];
  let start = s.vatFirstPeriodStart ?? s.conversionDate;
  const t = today();
  while (start <= t) {
    const end = addDays(addMonths(start, s.vatPeriodMonths), -1);
    // HMRC deadline: 1 month and 7 days after period end
    out.push({ start, end, due: addDays(addMonths(addDays(end, 1), 1), 6), ret: returns.find((r) => r.periodStart === start && r.periodEnd === end) });
    start = addDays(end, 1);
  }
  return out.reverse();
}

export async function computeVatReturn(periodStart: string, periodEnd: string) {
  const rates = await db.vatRates.toArray();
  const kinds = new Map(rates.map((r) => [r.code, r.kind]));
  const lines = await db.lines.where('date').between(periodStart, periodEnd, true, true).toArray();
  return calcVatReturn(lines, (c) => kinds.get(c), periodStart, periodEnd);
}

export async function fileVatReturn(periodStart: string, periodEnd: string) {
  const s = await getSettings();
  if (!s.vatRegistered || !s.vatNumber) throw new LedgerError('Add your VAT registration number in settings first');
  if (periodEnd >= today()) throw new LedgerError('You can only file once the period has ended');
  const existing = await db.vatReturns.where('periodEnd').equals(periodEnd).first();
  if (existing?.status === 'FILED') throw new LedgerError('This period has already been filed');
  const prev = (await vatPeriods()).filter((p) => p.end < periodEnd && !p.ret);
  if (prev.length) throw new LedgerError(`File the earlier period ending ${prev[prev.length - 1].end} first`);
  const { boxes } = await computeVatReturn(periodStart, periodEnd);
  const receipt = await demoHmrc.submit({ vrn: s.vatNumber, periodKey: periodEnd.slice(2, 7).replace('-', 'A'), boxes });
  const ret: VatReturn = { id: existing?.id ?? uid('vat_'), periodStart, periodEnd, boxes, status: 'FILED', filedAt: receipt.processedAt, receipt: receipt.receiptId };
  await tx(async () => {
    await db.vatReturns.put(ret);
    const cur = await getSettings();
    if (!cur.vatLockDate || cur.vatLockDate < periodEnd) await db.settings.put({ ...cur, vatLockDate: periodEnd });
    await audit('file', 'VAT return', ret.id, `${periodStart} to ${periodEnd} box 5 ${(boxes[5] / 100).toFixed(2)} (demo receipt ${receipt.receiptId})`);
  });
  return { ret, message: receipt.message };
}

/* ---------------- Period lock & year end ---------------- */

export async function setLockDate(date: string | undefined) {
  await updateSettings({ lockDate: date }, `lock date set to ${date ?? 'none'}`);
}

/**
 * Close a financial year: post a closing journal (flagged isClosing) that moves the year's
 * income and expense balances into retained earnings, then lock the year.
 */
export async function closeYear(fyEnd: string) {
  return tx(async () => {
    const s = await getSettings();
    if (s.closedYears.includes(fyEnd)) throw new LedgerError('That year is already closed');
    const fy = financialYear(fyEnd, s.fyEndMonth, s.fyEndDay);
    if (fy.end !== fyEnd) throw new LedgerError(`${fyEnd} is not a financial year end`);
    if (fyEnd >= today()) throw new LedgerError('The year has not ended yet');
    const accounts = await db.accounts.toArray();
    const sys = await systemAccounts();
    const lines = await db.lines.where('date').between(fy.start, fy.end, true, true).toArray();
    const b = balances(lines, { excludeClosing: true });
    const out: DraftLine[] = [];
    let profit = 0;
    for (const a of accounts) {
      if (a.type !== 'REVENUE' && a.type !== 'EXPENSE') continue;
      const net = b.get(a.id)?.net ?? 0;
      if (net === 0) continue;
      out.push({ accountId: a.id, debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0, description: 'Year-end close' });
      profit -= net;
    }
    if (profit !== 0) out.push({ accountId: sys.RETAINED, debit: profit < 0 ? -profit : 0, credit: profit > 0 ? profit : 0, description: 'Profit for the year' });
    let jId: string | undefined;
    if (out.length >= 2) {
      const lockBackup = s.lockDate;
      if (lockBackup && lockBackup >= fyEnd) throw new LedgerError('Move the lock date before the year end to close it');
      const j = await postJournal({ date: fyEnd, narration: `Year-end close ${fy.start} to ${fy.end}`, source: 'YEAR_END', isClosing: true, lines: out });
      jId = j.id;
    }
    const cur = await getSettings();
    await db.settings.put({ ...cur, closedYears: [...cur.closedYears, fyEnd], lockDate: !cur.lockDate || cur.lockDate < fyEnd ? fyEnd : cur.lockDate });
    await audit('close', 'financial year', fyEnd, `profit ${(profit / 100).toFixed(2)} moved to retained earnings`);
    return { profit, journalId: jId };
  });
}
