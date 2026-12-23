/**
 * Banking: spend/receive money, transfers, statement lines (CSV import and demo feed),
 * reconciliation (match, create, transfer, split, undo) and bank rules.
 */
import { db } from '../db/db';
import type { AmountsAre, BankRule, JournalLine, Payment, StatementLine } from '../db/types';
import { addDays, diffDays, isValidISO, today } from '../lib/dates';
import { uid } from '../lib/id';
import { parseMoney, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { compact, LedgerError, postJournal, reverseJournal, systemAccounts, voidedJournalIds, type DraftLine } from '../ledger/engine';
import { rateFor, splitVat } from '../ledger/vat';
import { nextDocNumber, tx } from './company';
import { docBalances, refreshDocStatus } from './docs';
import { planAllocations } from './payments';
import { demoBankFeed } from './providers';

export interface MoneyLine { accountId: string; taxCode: string; amount: Pence; description?: string; projectId?: string }

/** Lines for "spend money"/"receive money": amounts are positive; direction from the bank's point of view. */
async function moneyLines(direction: 1 | -1, lines: MoneyLine[], amountsAre: AmountsAre, date: string, contactId?: string): Promise<{ lines: DraftLine[]; total: Pence }> {
  const sys = await systemAccounts();
  const rates = await db.vatRates.toArray();
  const out: DraftLine[] = [];
  let total = 0;
  for (const l of lines) {
    if (!l.accountId) throw new LedgerError('Choose an account for every line');
    if (!Number.isSafeInteger(l.amount) || l.amount === 0) throw new LedgerError('Every line needs an amount');
    const r = amountsAre === 'NOTAX' ? { rateBp: 0 } : rateFor(rates, l.taxCode || 'NOVAT', date);
    const { net, vat } = splitVat(l.amount, r.rateBp, amountsAre);
    total += net + vat;
    const meta = { contactId, taxCode: amountsAre === 'NOTAX' ? undefined : l.taxCode, description: l.description, projectId: l.projectId };
    // money in: credit income lines; money out: debit expense lines
    const signed = -direction * net; // as debit
    out.push({ accountId: l.accountId, debit: signed > 0 ? signed : 0, credit: signed < 0 ? -signed : 0, ...meta });
    if (vat) {
      const v = -direction * vat;
      out.push({ accountId: sys.VAT, debit: v > 0 ? v : 0, credit: v < 0 ? -v : 0, ...meta, vatLine: true, description: `VAT ${l.taxCode}` });
    }
  }
  return { lines: out, total };
}

export interface BankTxnInput {
  bankAccountId: string;
  date: string;
  direction: 'IN' | 'OUT';
  contactId?: string;
  reference?: string;
  amountsAre?: AmountsAre;
  lines: MoneyLine[];
}

/** Spend or receive money directly from a bank account (no invoice). Returns the journal and the bank line id. */
export async function postBankTransaction(input: BankTxnInput, source: 'BANK' | 'EXPENSE' | 'PAYROLL' | 'VAT' = 'BANK') {
  return tx(async () => {
    const bank = await db.bankAccounts.get(input.bankAccountId);
    if (!bank) throw new LedgerError('Choose a bank account');
    const d = input.direction === 'IN' ? 1 : -1;
    const { lines, total } = await moneyLines(d, input.lines, input.amountsAre ?? 'INCLUSIVE', input.date, input.contactId);
    if (total <= 0) throw new LedgerError('Total must be more than zero');
    const bankDebit = d * total;
    const all: DraftLine[] = [{ accountId: bank.id, debit: bankDebit > 0 ? bankDebit : 0, credit: bankDebit < 0 ? -bankDebit : 0, contactId: input.contactId, description: input.reference }, ...lines];
    const j = await postJournal({ date: input.date, narration: `${input.direction === 'IN' ? 'Receive' : 'Spend'} money${input.reference ? `: ${input.reference}` : ''}`, source, lines: all }, { quietAudit: true });
    const bankLine = (await db.lines.where('journalId').equals(j.id).toArray()).find((l) => l.accountId === bank.id)!;
    await audit('create', 'bank transaction', j.id, `${input.direction} ${(total / 100).toFixed(2)} ${input.reference ?? ''}`);
    return { journal: j, bankLineId: bankLine.id, total };
  });
}

export async function transfer(fromId: string, toId: string, amount: Pence, date: string, reference = 'Transfer') {
  if (fromId === toId) throw new LedgerError('Choose two different accounts');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new LedgerError('Enter a positive amount');
  return tx(async () => {
    const [a, b] = await Promise.all([db.bankAccounts.get(fromId), db.bankAccounts.get(toId)]);
    if (!a || !b) throw new LedgerError('Choose bank accounts');
    const j = await postJournal({ date, narration: `Transfer ${a.name} → ${b.name}`, source: 'TRANSFER', lines: [
      { accountId: b.id, debit: amount, credit: 0, description: reference },
      { accountId: a.id, debit: 0, credit: amount, description: reference },
    ] }, { quietAudit: true });
    const lines = await db.lines.where('journalId').equals(j.id).toArray();
    await audit('create', 'transfer', j.id, `${(amount / 100).toFixed(2)} ${a.name} → ${b.name}`);
    return { journal: j, fromLineId: lines.find((l) => l.accountId === a.id)!.id, toLineId: lines.find((l) => l.accountId === b.id)!.id };
  });
}

/* ---------------- Statement lines ---------------- */

export interface CsvMapping { date: string; amount?: string; moneyIn?: string; moneyOut?: string; description: string; reference?: string; dateFormat: 'YMD' | 'DMY' | 'MDY' }

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = '';
  let q = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { cur.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      cur.push(field); field = '';
      if (cur.some((x) => x.trim() !== '')) rows.push(cur);
      cur = [];
    } else field += c;
  }
  cur.push(field);
  if (cur.some((x) => x.trim() !== '')) rows.push(cur);
  const headers = (rows.shift() ?? []).map((h) => h.trim());
  return { headers, rows: rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))) };
}

export function toCsv(headers: string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

export function parseDate(s: string, fmt: CsvMapping['dateFormat']): string | null {
  const parts = s.trim().split(/[/.\-\s]/).filter(Boolean);
  if (parts.length !== 3) return null;
  let y: string, m: string, d: string;
  if (fmt === 'YMD') [y, m, d] = parts; else if (fmt === 'DMY') [d, m, y] = parts; else [m, d, y] = parts;
  if (y.length === 2) y = `20${y}`;
  const iso = `${y.padStart(4, '0')}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return isValidISO(iso) ? iso : null;
}

export async function importStatement(bankAccountId: string, rows: Record<string, string>[], map: CsvMapping) {
  return tx(async () => {
    const batch = uid('imp_');
    const existing = await db.statementLines.where('bankAccountId').equals(bankAccountId).toArray();
    const key = (s: { date: string; amount: number; description: string }) => `${s.date}|${s.amount}|${s.description.toLowerCase()}`;
    const seen = new Set(existing.map(key));
    const errors: string[] = [];
    let dupes = 0;
    const toAdd: StatementLine[] = [];
    rows.forEach((r, i) => {
      const date = parseDate(r[map.date] ?? '', map.dateFormat);
      let amount: number | null = null;
      if (map.amount) amount = parseMoney(r[map.amount]);
      else {
        const inn = map.moneyIn ? parseMoney(r[map.moneyIn] || '0') ?? 0 : 0;
        const out = map.moneyOut ? parseMoney(r[map.moneyOut] || '0') ?? 0 : 0;
        amount = inn - Math.abs(out);
      }
      const description = (r[map.description] ?? '').trim();
      if (!date) { errors.push(`Row ${i + 2}: unreadable date "${r[map.date] ?? ''}"`); return; }
      if (amount === null || amount === 0) { errors.push(`Row ${i + 2}: missing amount`); return; }
      const line = { date, amount, description: description || '(no description)' };
      if (seen.has(key(line))) { dupes++; return; }
      seen.add(key(line));
      toAdd.push({ id: uid('sl_'), bankAccountId, ...line, reference: map.reference ? r[map.reference] : undefined, source: 'IMPORT', importBatch: batch, reconciled: 0, matchedLineIds: [], createdJournalIds: [] });
    });
    await db.statementLines.bulkAdd(toAdd);
    const added = toAdd.length;
    await audit('import', 'bank statement', bankAccountId, `${added} lines imported, ${dupes} duplicates skipped, ${errors.length} errors`);
    return { added, dupes, errors, batch };
  });
}

/** Pull new transactions from the (demo) bank feed. */
export async function refreshFeed(bankAccountId: string) {
  const ba = await db.bankAccounts.get(bankAccountId);
  if (!ba || ba.feed !== 'DEMO') throw new LedgerError('This account has no demo feed connected');
  const last = (await db.statementLines.where('bankAccountId').equals(bankAccountId).toArray()).reduce((m, s) => (s.date > m ? s.date : m), addDays(today(), -14));
  const since = last < today() ? addDays(last, 1) : today();
  const txns = await demoBankFeed.fetchTransactions(bankAccountId, since, today(), Date.now() % 100000);
  await tx(async () => {
    for (const t of txns) await db.statementLines.add({ ...t, id: uid('sl_'), reconciled: 0, matchedLineIds: [], createdJournalIds: [] });
    await audit('feed', 'bank statement', bankAccountId, `${txns.length} demo feed lines`);
  });
  return txns.length;
}

export async function addStatementLine(bankAccountId: string, date: string, description: string, amount: Pence, reference?: string) {
  if (!isValidISO(date) || !amount) throw new LedgerError('Enter a date and amount');
  const s: StatementLine = { id: uid('sl_'), bankAccountId, date, description, amount, reference, source: 'MANUAL', reconciled: 0, matchedLineIds: [], createdJournalIds: [] };
  await db.statementLines.add(s);
  return s;
}

export async function deleteStatementLine(id: string) {
  const s = await db.statementLines.get(id);
  if (!s) return;
  if (s.reconciled) throw new LedgerError('Undo the reconciliation before deleting this statement line');
  await db.statementLines.delete(id);
  await audit('delete', 'statement line', id, `${s.date} ${s.description} ${(s.amount / 100).toFixed(2)}`);
}

/* ---------------- Reconciliation ---------------- */

/** Bank journal lines not yet reconciled to any statement line (excluding voided pairs and opening balances). */
export async function unreconciledBankLines(bankAccountId: string): Promise<JournalLine[]> {
  const [lines, stmts, voided, journals] = await Promise.all([
    db.lines.where('accountId').equals(bankAccountId).toArray(),
    db.statementLines.where('bankAccountId').equals(bankAccountId).toArray(),
    voidedJournalIds(),
    db.journals.where('source').equals('OPENING').toArray(),
  ]);
  const matched = new Set(stmts.flatMap((s) => s.matchedLineIds));
  const opening = new Set(journals.map((j) => j.id));
  return lines.filter((l) => !matched.has(l.id) && !voided.has(l.journalId) && !opening.has(l.journalId));
}

export interface Suggestion { kind: 'line' | 'doc' | 'rule'; score: number; label: string; lineIds?: string[]; docId?: string; rule?: BankRule; amount: Pence }

export async function suggestionsFor(stmt: StatementLine): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const open = await unreconciledBankLines(stmt.bankAccountId);
  const journals = new Map((await db.journals.bulkGet(open.map((l) => l.journalId))).filter(Boolean).map((j) => [j!.id, j!]));
  for (const l of open) {
    const amt = l.debit - l.credit;
    if (amt !== stmt.amount) continue;
    const days = Math.abs(diffDays(l.date, stmt.date));
    if (days > 30) continue;
    out.push({ kind: 'line', score: 100 - days, label: `${journals.get(l.journalId)?.narration ?? 'Bank entry'} (${l.date})`, lineIds: [l.id], amount: amt });
  }
  const docs = await db.docs.where('status').equals('APPROVED').toArray();
  const contacts = new Map((await db.contacts.toArray()).map((c) => [c.id, c]));
  for (const d of docs) {
    const sign = d.kind === 'INV' || d.kind === 'PCN' ? 1 : -1;
    if (Math.sign(stmt.amount) !== sign || d.currency !== 'GBP') continue;
    const { outstanding } = await docBalances(d);
    if (outstanding !== Math.abs(stmt.amount)) continue;
    const name = contacts.get(d.contactId)?.name ?? '';
    const text = `${stmt.description} ${stmt.reference ?? ''}`.toLowerCase();
    const bonus = (text.includes(d.number.toLowerCase()) ? 30 : 0) + (name && text.includes(name.toLowerCase().split(' ')[0]) ? 15 : 0);
    out.push({ kind: 'doc', score: 50 + bonus, label: `${d.number} ${name}`, docId: d.id, amount: outstanding });
  }
  const rule = await matchRule(stmt);
  if (rule) out.push({ kind: 'rule', score: 40, label: `Rule: ${rule.name}`, rule, amount: Math.abs(stmt.amount) });
  return out.sort((a, b) => b.score - a.score);
}

export function ruleMatches(rule: BankRule, s: StatementLine): boolean {
  if (!rule.active) return false;
  if (rule.bankAccountId && rule.bankAccountId !== s.bankAccountId) return false;
  if (rule.direction === 'IN' && s.amount < 0) return false;
  if (rule.direction === 'OUT' && s.amount > 0) return false;
  const test = (c: BankRule['conditions'][number]) => {
    if (c.field === 'amount') {
      const v = parseMoney(c.value);
      if (v === null) return false;
      const a = Math.abs(s.amount);
      return c.op === 'equals' ? a === Math.abs(v) : c.op === 'gt' ? a > Math.abs(v) : c.op === 'lt' ? a < Math.abs(v) : false;
    }
    const hay = (c.field === 'description' ? s.description : s.reference ?? '').toLowerCase();
    const needle = c.value.toLowerCase();
    return c.op === 'contains' ? hay.includes(needle) : c.op === 'equals' ? hay === needle : c.op === 'starts' ? hay.startsWith(needle) : false;
  };
  if (rule.conditions.length === 0) return false;
  return rule.match === 'ALL' ? rule.conditions.every(test) : rule.conditions.some(test);
}

export async function matchRule(s: StatementLine): Promise<BankRule | undefined> {
  const rules = (await db.bankRules.toArray()).sort((a, b) => a.priority - b.priority);
  return rules.find((r) => ruleMatches(r, s));
}

async function markReconciled(stmtId: string, lineIds: string[], createdJournalIds: string[]) {
  const s = await db.statementLines.get(stmtId);
  if (!s) throw new LedgerError('Statement line not found');
  const lines = (await db.lines.bulkGet(lineIds)).filter(Boolean) as JournalLine[];
  if (lines.length !== lineIds.length) throw new LedgerError('Some entries no longer exist');
  for (const l of lines) if (l.accountId !== s.bankAccountId) throw new LedgerError('Entries must be on the same bank account');
  const total = lines.reduce((t, l) => t + l.debit - l.credit, 0);
  if (total !== s.amount) throw new LedgerError(`Selected entries total ${(total / 100).toFixed(2)} but the statement line is ${(s.amount / 100).toFixed(2)}`);
  const already = await db.statementLines.where('bankAccountId').equals(s.bankAccountId).filter((x) => x.id !== s.id && x.matchedLineIds.some((id) => lineIds.includes(id))).count();
  if (already) throw new LedgerError('One of these entries is already reconciled to another statement line');
  await db.statementLines.put({ ...s, reconciled: 1, matchedLineIds: lineIds, createdJournalIds: [...s.createdJournalIds, ...createdJournalIds], reconciledAt: new Date().toISOString() });
}

async function openStmt(stmtId: string): Promise<StatementLine> {
  const s = await db.statementLines.get(stmtId);
  if (!s) throw new LedgerError('Statement line not found');
  if (s.reconciled) throw new LedgerError('Already reconciled');
  return s;
}

/** Match a statement line to one or more existing bank entries. */
export async function reconcileMatch(stmtId: string, lineIds: string[]) {
  await tx(async () => {
    await openStmt(stmtId);
    await markReconciled(stmtId, lineIds, []);
    await audit('reconcile', 'statement line', stmtId, `matched ${lineIds.length} entr${lineIds.length === 1 ? 'y' : 'ies'}`);
  });
}

export type SplitPart =
  | { type: 'doc'; docId: string; amount: Pence }
  | { type: 'account'; accountId: string; taxCode: string; amount: Pence; description?: string; projectId?: string };

/**
 * Reconcile a statement line by creating ONE journal that can pay documents and/or code amounts
 * to accounts ("create", "match to invoice" and "split" are all cases of this).
 * Parts are positive amounts; the statement line's sign gives the direction.
 */
export async function reconcileSplit(stmtId: string, parts: SplitPart[], opts: { contactId?: string; reference?: string } = {}) {
  return tx(async () => {
    const s = await openStmt(stmtId);
    if (parts.length === 0) throw new LedgerError('Add at least one line');
    const direction: 1 | -1 = s.amount > 0 ? 1 : -1;
    const docParts = parts.filter((p): p is Extract<SplitPart, { type: 'doc' }> => p.type === 'doc');
    const accParts = parts.filter((p): p is Extract<SplitPart, { type: 'account' }> => p.type === 'account');
    const plan = docParts.length ? await planAllocations(docParts.map((p) => ({ docId: p.docId, amount: p.amount }))) : { lines: [] as DraftLine[], bankEffect: 0, contactId: undefined, docs: [] };
    if (plan.docs.some((d) => d.currency !== 'GBP')) throw new LedgerError('Use Record payment for foreign currency documents');
    const contactId = opts.contactId ?? plan.contactId;
    const money = accParts.length ? await moneyLines(direction, accParts.map((p) => ({ accountId: p.accountId, taxCode: p.taxCode, amount: p.amount, description: p.description, projectId: p.projectId })), 'INCLUSIVE', s.date, contactId) : { lines: [] as DraftLine[], total: 0 };
    const bankDebit = plan.bankEffect + direction * money.total;
    if (bankDebit !== s.amount) throw new LedgerError(`Lines total ${(Math.abs(bankDebit) / 100).toFixed(2)} ${Math.sign(bankDebit) !== Math.sign(s.amount) && bankDebit !== 0 ? '(wrong direction) ' : ''}but the statement line is ${(Math.abs(s.amount) / 100).toFixed(2)}`);
    const bankLine: DraftLine = { accountId: s.bankAccountId, debit: bankDebit > 0 ? bankDebit : 0, credit: bankDebit < 0 ? -bankDebit : 0, contactId, description: s.description };
    const paymentId = docParts.length ? uid('p_') : undefined;
    const j = await postJournal({ date: s.date, narration: `Bank: ${s.description}${opts.reference ? ` (${opts.reference})` : ''}`, source: docParts.length ? 'PAYMENT' : 'BANK', sourceId: paymentId, lines: compact([bankLine, ...plan.lines, ...money.lines]) }, { quietAudit: true });
    const bl = (await db.lines.where('journalId').equals(j.id).toArray()).find((l) => l.accountId === s.bankAccountId)!;
    if (paymentId) {
      const p: Payment = { id: paymentId, date: s.date, bankAccountId: s.bankAccountId, contactId, direction: direction === 1 ? 'IN' : 'OUT', amount: Math.abs(s.amount), allocations: docParts.map((d) => ({ docId: d.docId, amount: d.amount })), reference: (await nextDocNumber('PAY')), journalId: j.id };
      await db.payments.add(p);
      for (const d of docParts) await refreshDocStatus(d.docId);
    }
    await markReconciled(stmtId, [bl.id], [j.id]);
    await audit('reconcile', 'statement line', stmtId, `created ${j.number} (${parts.length} part${parts.length === 1 ? '' : 's'})`);
    return j;
  });
}

/** Reconcile a statement line as a transfer to/from another bank account. */
export async function reconcileTransfer(stmtId: string, otherBankId: string) {
  return tx(async () => {
    const s = await openStmt(stmtId);
    const amt = Math.abs(s.amount);
    const r = s.amount < 0 ? await transfer(s.bankAccountId, otherBankId, amt, s.date, s.description) : await transfer(otherBankId, s.bankAccountId, amt, s.date, s.description);
    const lineId = s.amount < 0 ? r.fromLineId : r.toLineId;
    await markReconciled(stmtId, [lineId], [r.journal.id]);
    await audit('reconcile', 'statement line', stmtId, `transfer ${r.journal.number}`);
    return r.journal;
  });
}

/** Undo a reconciliation. Entries created from the statement line are reversed; matched entries are left in place. */
export async function undoReconcile(stmtId: string) {
  await tx(async () => {
    const s = await db.statementLines.get(stmtId);
    if (!s || !s.reconciled) throw new LedgerError('Statement line is not reconciled');
    const settings = await db.settings.get('company');
    for (const jid of s.createdJournalIds) {
      const already = await db.journals.where('reversesId').equals(jid).first();
      if (already) continue;
      const lockOk = !settings?.lockDate || s.date > settings.lockDate;
      await reverseJournal(jid, lockOk ? s.date : today(), 'reconciliation undone');
      const pay = await db.payments.where('journalId').equals(jid).first();
      if (pay) {
        await db.payments.put({ ...pay, voided: true });
        for (const a of pay.allocations) await refreshDocStatus(a.docId);
      }
    }
    await db.statementLines.put({ ...s, reconciled: 0, matchedLineIds: [], createdJournalIds: [], reconciledAt: undefined });
    await audit('unreconcile', 'statement line', stmtId, `${s.date} ${s.description}`);
  });
}

/** Apply a bank rule to a statement line (creates and reconciles). */
export async function applyRule(stmtId: string, rule: BankRule) {
  const s = await openStmt(stmtId);
  return reconcileSplit(stmtId, [{ type: 'account', accountId: rule.accountId, taxCode: rule.taxCode, amount: Math.abs(s.amount), description: rule.description ?? s.description }], { contactId: rule.contactId, reference: `rule ${rule.name}` });
}

export async function saveRule(rule: Omit<BankRule, 'id'> & { id?: string }) {
  if (!rule.name.trim()) throw new LedgerError('Name the rule');
  if (!rule.accountId) throw new LedgerError('Choose an account');
  if (rule.conditions.length === 0 || rule.conditions.some((c) => !c.value.trim())) throw new LedgerError('Add at least one complete condition');
  const r: BankRule = { ...rule, id: rule.id ?? uid('br_') };
  await db.bankRules.put(r);
  await audit(rule.id ? 'update' : 'create', 'bank rule', r.id, r.name);
  return r;
}

/* ---------------- Balances ---------------- */

export async function bankSummary(bankAccountId: string) {
  const [ba, stmts, lines] = await Promise.all([
    db.bankAccounts.get(bankAccountId),
    db.statementLines.where('bankAccountId').equals(bankAccountId).toArray(),
    db.lines.where('accountId').equals(bankAccountId).toArray(),
  ]);
  const opening = ba?.statementOpening ?? 0;
  const statementBalance = opening + stmts.reduce((t, s) => t + s.amount, 0);
  const reconciledStatement = opening + stmts.filter((s) => s.reconciled).reduce((t, s) => t + s.amount, 0);
  const ledgerBalance = lines.reduce((t, l) => t + l.debit - l.credit, 0);
  const matched = new Set(stmts.flatMap((s) => s.matchedLineIds));
  const openingJournals = new Set((await db.journals.where('source').equals('OPENING').toArray()).map((j) => j.id));
  const reconciledLedger = lines.filter((l) => matched.has(l.id) || openingJournals.has(l.journalId)).reduce((t, l) => t + l.debit - l.credit, 0);
  const unreconciledCount = stmts.filter((s) => !s.reconciled).length;
  const lastStatementDate = stmts.reduce((m, s) => (s.date > m ? s.date : m), '');
  return { statementBalance, reconciledStatement, ledgerBalance, reconciledLedger, unreconciledCount, lastStatementDate, opening };
}
