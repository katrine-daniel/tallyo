import { db } from '../db/db';
import type { Account, CompanySettings, Journal, JournalLine, JournalSource } from '../db/types';
import { isValidISO } from '../lib/dates';
import { uid } from '../lib/id';
import type { Pence } from '../lib/money';
import { getSession } from '../state/session';
import { audit } from './audit';

export type DraftLine = Omit<JournalLine, 'id' | 'journalId' | 'date' | 'isClosing'>;
export interface DraftJournal {
  date: string;
  narration: string;
  source: JournalSource;
  sourceId?: string;
  reversesId?: string;
  isClosing?: boolean;
  lines: DraftLine[];
}

export class LedgerError extends Error {
  constructor(message: string) { super(message); this.name = 'LedgerError'; }
}

type LineExtra = Partial<Omit<DraftLine, 'accountId' | 'debit' | 'credit'>>;

/** Debit line builder. A negative amount becomes a credit. Zero returns null (dropped). */
export function dr(accountId: string, amount: Pence, extra: LineExtra = {}): DraftLine | null {
  if (amount === 0) return null;
  return amount > 0
    ? { accountId, debit: amount, credit: 0, ...extra }
    : { accountId, debit: 0, credit: -amount, ...extra, fxAmount: extra.fxAmount };
}
/** Credit line builder. A negative amount becomes a debit. */
export function cr(accountId: string, amount: Pence, extra: LineExtra = {}): DraftLine | null {
  if (amount === 0) return null;
  return amount > 0 ? { accountId, debit: 0, credit: amount, ...extra } : { accountId, debit: -amount, credit: 0, ...extra };
}
export function compact(lines: (DraftLine | null | undefined)[]): DraftLine[] {
  return lines.filter((l): l is DraftLine => !!l);
}

export interface ValidationContext {
  accounts: Map<string, Account>;
  settings: Pick<CompanySettings, 'lockDate' | 'vatLockDate'>;
}

/** Pure validation of a journal. Throws LedgerError describing the first problem. */
export function validateJournal(j: DraftJournal, ctx: ValidationContext): void {
  if (!isValidISO(j.date)) throw new LedgerError(`Invalid journal date "${j.date}"`);
  if (!j.narration?.trim()) throw new LedgerError('A journal needs a narration');
  if (j.lines.length < 2) throw new LedgerError('A journal needs at least two lines');
  let debits = 0;
  let credits = 0;
  for (const [i, l] of j.lines.entries()) {
    const n = i + 1;
    if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit)) throw new LedgerError(`Line ${n}: amounts must be whole pence`);
    if (l.debit < 0 || l.credit < 0) throw new LedgerError(`Line ${n}: amounts cannot be negative`);
    if ((l.debit > 0) === (l.credit > 0)) throw new LedgerError(`Line ${n}: enter either a debit or a credit`);
    const acc = ctx.accounts.get(l.accountId);
    if (!acc) throw new LedgerError(`Line ${n}: unknown account`);
    if (acc.archived) throw new LedgerError(`Line ${n}: account ${acc.code} ${acc.name} is archived`);
    debits += l.debit;
    credits += l.credit;
  }
  if (debits !== credits) {
    throw new LedgerError(`Debits (${(debits / 100).toFixed(2)}) must equal credits (${(credits / 100).toFixed(2)})`);
  }
  if (debits === 0) throw new LedgerError('Journal total cannot be zero');
  const lock = ctx.settings.lockDate;
  if (lock && j.date <= lock) throw new LedgerError(`The period up to ${lock} is locked. Choose a later date or ask an adviser to move the lock date.`);
  const vatLock = ctx.settings.vatLockDate;
  if (vatLock && j.date <= vatLock && j.lines.some((l) => l.taxCode && l.taxCode !== 'NOVAT')) {
    throw new LedgerError(`VAT has been filed up to ${vatLock}. VAT-bearing entries must be dated after that.`);
  }
}

export async function loadContext(): Promise<ValidationContext> {
  const [accounts, settings] = await Promise.all([db.accounts.toArray(), db.settings.get('company')]);
  return { accounts: new Map(accounts.map((a) => [a.id, a])), settings: settings ?? {} };
}

async function nextNumber(key: 'JNL'): Promise<string> {
  const s = await db.settings.get('company');
  if (!s) throw new LedgerError('Company settings missing');
  const seq = s.numbering[key];
  const number = `${seq.prefix}${String(seq.next).padStart(seq.pad, '0')}`;
  s.numbering[key] = { ...seq, next: seq.next + 1 };
  await db.settings.put(s);
  return number;
}

/**
 * Post a journal. This is the ONLY way entries reach the ledger (seed data included).
 * Runs inside a transaction: validation, numbering, write and audit succeed or fail together.
 */
export async function postJournal(draft: DraftJournal, opts: { quietAudit?: boolean; ctx?: ValidationContext } = {}): Promise<Journal> {
  return db.transaction('rw', [db.settings, db.accounts, db.journals, db.lines, db.audit], async () => {
    const ctx = opts.ctx ?? (await loadContext());
    if (opts.ctx) {
      // refresh lock dates which may have changed during a long batch
      const s = await db.settings.get('company');
      ctx.settings = s ?? ctx.settings;
    }
    validateJournal(draft, ctx);
    const id = uid('j_');
    const journal: Journal = {
      id,
      number: await nextNumber('JNL'),
      date: draft.date,
      narration: draft.narration.trim(),
      source: draft.source,
      sourceId: draft.sourceId,
      reversesId: draft.reversesId,
      isClosing: draft.isClosing || undefined,
      createdAt: new Date().toISOString(),
      createdBy: getSession()?.userName ?? 'System',
    };
    const lines: JournalLine[] = draft.lines.map((l) => ({
      ...l,
      id: uid('l_'),
      journalId: id,
      date: draft.date,
      isClosing: draft.isClosing || undefined,
    }));
    await db.journals.add(journal);
    await db.lines.bulkAdd(lines);
    if (!opts.quietAudit) await audit('post', 'journal', id, `${journal.number} ${journal.narration}`);
    return journal;
  });
}

/** Returns the reversal journal for id, if any. */
export async function findReversal(journalId: string): Promise<Journal | undefined> {
  return db.journals.where('reversesId').equals(journalId).first();
}

/**
 * Reverse (void) a posted journal by posting an equal and opposite journal.
 * The original is never modified. A journal can only be reversed once, and reversals cannot be reversed.
 */
export async function reverseJournal(journalId: string, date: string | undefined, reason: string): Promise<Journal> {
  return db.transaction('rw', [db.settings, db.accounts, db.journals, db.lines, db.audit], async () => {
    const orig = await db.journals.get(journalId);
    if (!orig) throw new LedgerError('Journal not found');
    if (orig.reversesId) throw new LedgerError('A reversal cannot itself be reversed. Post a new journal instead.');
    if (await findReversal(journalId)) throw new LedgerError(`Journal ${orig.number} has already been reversed`);
    const lines = await db.lines.where('journalId').equals(journalId).toArray();
    const rev = await postJournal({
      date: date ?? orig.date,
      narration: `Reversal of ${orig.number}: ${reason}`,
      source: 'REVERSAL',
      sourceId: orig.sourceId,
      reversesId: orig.id,
      isClosing: orig.isClosing,
      lines: lines.map((l) => ({
        accountId: l.accountId,
        debit: l.credit,
        credit: l.debit,
        description: l.description,
        contactId: l.contactId,
        docId: l.docId,
        taxCode: l.taxCode,
        vatLine: l.vatLine,
        projectId: l.projectId,
        currency: l.currency,
        fxAmount: l.fxAmount !== undefined ? -l.fxAmount : undefined,
      })),
    }, { quietAudit: true });
    await audit('reverse', 'journal', orig.id, `${orig.number} reversed by ${rev.number}: ${reason}`);
    return rev;
  });
}

/** Set of journal ids that are reversed or are reversals. Useful for hiding voided entries in lists. */
export async function voidedJournalIds(): Promise<Set<string>> {
  const revs = await db.journals.where('reversesId').above('').toArray();
  const s = new Set<string>();
  for (const r of revs) { s.add(r.id); if (r.reversesId) s.add(r.reversesId); }
  return s;
}

export async function accountBySystem(key: Account['system']): Promise<Account> {
  const a = await db.accounts.where('system').equals(key as string).first();
  if (!a) throw new LedgerError(`System account ${key} is missing from the chart of accounts`);
  return a;
}

export async function systemAccounts(): Promise<Record<string, string>> {
  const all = await db.accounts.toArray();
  const out: Record<string, string> = {};
  for (const a of all) if (a.system) out[a.system] = a.id;
  return out;
}
