import { BACKUP_TABLES, db, meta, useCompanyDb, type CompanyMeta, type PlanId } from '../db/db';
import type { Account, BankAccount, CompanySettings, User } from '../db/types';
import { addDays, today } from '../lib/dates';
import { uid } from '../lib/id';
import { audit } from '../ledger/audit';
import { defaultChart } from '../ledger/coa';
import { DEFAULT_VAT_RATES } from '../ledger/vat';
import { DEMO_CURRENCIES } from './providers';

export function tx<T>(fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', db.tables, fn);
}

export function defaultSettings(name: string, overrides: Partial<CompanySettings> = {}): CompanySettings {
  const conv = overrides.conversionDate ?? today().slice(0, 8) + '01';
  return {
    id: 'company',
    name,
    legalName: name,
    industry: 'Professional services',
    address: { country: 'United Kingdom' },
    fyEndMonth: 3,
    fyEndDay: 31,
    baseCurrency: 'GBP',
    vatRegistered: true,
    vatScheme: 'STANDARD',
    vatPeriodMonths: 3,
    vatFirstPeriodStart: conv,
    conversionDate: conv,
    branding: { accent: '#136f60', footer: 'Thank you for your business.', showVatNumber: true, paymentInstructions: 'Please pay by bank transfer quoting the invoice number.' },
    paymentTermsDays: 30,
    billTermsDays: 30,
    numbering: {
      INV: { prefix: 'INV-', next: 1, pad: 4 },
      QUOTE: { prefix: 'QU-', next: 1, pad: 4 },
      SCN: { prefix: 'CN-', next: 1, pad: 4 },
      BILL: { prefix: 'BILL-', next: 1, pad: 4 },
      PCN: { prefix: 'SCR-', next: 1, pad: 4 },
      PO: { prefix: 'PO-', next: 1, pad: 4 },
      JNL: { prefix: 'J', next: 1, pad: 5 },
      PAY: { prefix: 'PAY-', next: 1, pad: 5 },
      ASSET: { prefix: 'FA-', next: 1, pad: 3 },
    },
    setup: {},
    closedYears: [],
    multiCurrency: true,
    isDemo: false,
    ...overrides,
  };
}

export const DEFAULT_USERS: User[] = [
  { id: 'u_owner', name: 'Morgan Ashby', email: 'morgan@example.test', role: 'OWNER', active: true },
  { id: 'u_acct', name: 'Priya Venn', email: 'priya@ledgerhouse.example.test', role: 'ACCOUNTANT', active: true },
  { id: 'u_book', name: 'Sam Okafor', email: 'sam@example.test', role: 'BOOKKEEPER', active: true },
  { id: 'u_sales', name: 'Jo Lindqvist', email: 'jo@example.test', role: 'SALES', active: true },
  { id: 'u_ro', name: 'Alex Read', email: 'alex@example.test', role: 'READONLY', active: true },
];

/** Create an empty company database with the UK defaults. Returns the company id. */
export async function createCompany(name: string, opts: { demo?: boolean; plan?: PlanId; accounts?: Account[]; settings?: Partial<CompanySettings> } = {}): Promise<string> {
  const id = uid('co_');
  await meta.companies.add({ id, name, createdAt: new Date().toISOString(), plan: opts.plan ?? 'GROW', isDemo: !!opts.demo });
  useCompanyDb(id);
  await db.open();
  await tx(async () => {
    await db.settings.put(defaultSettings(name, { isDemo: !!opts.demo, ...opts.settings }));
    await db.accounts.bulkPut(opts.accounts ?? defaultChart());
    await db.vatRates.bulkPut(DEFAULT_VAT_RATES);
    await db.currencies.bulkPut(DEMO_CURRENCIES.map((c) => ({ ...c, updatedAt: new Date().toISOString() })));
    await db.users.bulkPut(DEFAULT_USERS);
    await audit('create', 'company', id, name);
  });
  return id;
}

export async function getSettings(): Promise<CompanySettings> {
  const s = await db.settings.get('company');
  if (!s) throw new Error('Company settings are missing');
  return s;
}

export async function updateSettings(patch: Partial<CompanySettings>, auditNote = 'settings updated') {
  await tx(async () => {
    const s = await getSettings();
    await db.settings.put({ ...s, ...patch, id: 'company' });
    await audit('update', 'settings', 'company', auditNote);
  });
  if (patch.name) await meta.companies.update(db.companyId, { name: patch.name });
}

export async function markSetup(step: string, done = true) {
  const s = await getSettings();
  await db.settings.put({ ...s, setup: { ...s.setup, [step]: done } });
}

/** Next document number for a sequence (increments the counter). Call inside a transaction. */
export async function nextDocNumber(kind: keyof CompanySettings['numbering']): Promise<string> {
  const s = await getSettings();
  const seq = s.numbering[kind];
  const number = `${seq.prefix}${String(seq.next).padStart(seq.pad, '0')}`;
  s.numbering[kind] = { ...seq, next: seq.next + 1 };
  await db.settings.put(s);
  return number;
}

export async function createBankAccount(input: { name: string; code: string; sortCode?: string; accountNumber?: string; statementOpening?: number; feed?: 'DEMO' | 'NONE'; colour?: string }): Promise<BankAccount> {
  return tx(async () => {
    if (await db.accounts.where('code').equals(input.code).first()) throw new Error(`Account code ${input.code} is already used`);
    const id = `acc_${input.code}`;
    await db.accounts.add({ id, code: input.code, name: input.name, type: 'ASSET', subtype: 'BANK', isBank: true, defaultTaxCode: 'NOVAT' });
    const ba: BankAccount = { id, name: input.name, sortCode: input.sortCode, accountNumber: input.accountNumber, currency: 'GBP', feed: input.feed ?? 'DEMO', statementOpening: input.statementOpening ?? 0, colour: input.colour };
    await db.bankAccounts.add(ba);
    await audit('create', 'bank account', id, input.name);
    return ba;
  });
}

/* ---------- Backup / restore ---------- */

export interface Backup { app: 'tallyo'; version: 1; exportedAt: string; company: CompanyMeta | undefined; tables: Record<string, unknown[]> }

export async function exportBackup(): Promise<Backup> {
  const tables: Record<string, unknown[]> = {};
  for (const t of BACKUP_TABLES) tables[t] = await db.table(t).toArray();
  return { app: 'tallyo', version: 1, exportedAt: new Date().toISOString(), company: await meta.companies.get(db.companyId), tables };
}

export function validateBackup(data: unknown): asserts data is Backup {
  const b = data as Backup;
  if (!b || b.app !== 'tallyo' || b.version !== 1 || typeof b.tables !== 'object') throw new Error('This file is not a Tallyo backup');
  for (const t of ['settings', 'accounts', 'journals', 'lines']) if (!Array.isArray(b.tables[t])) throw new Error(`Backup is missing the ${t} table`);
  // verify the ledger in the backup balances before accepting it
  const lines = b.tables.lines as { debit: number; credit: number; journalId: string }[];
  const byJ = new Map<string, number>();
  for (const l of lines) byJ.set(l.journalId, (byJ.get(l.journalId) ?? 0) + l.debit - l.credit);
  for (const [j, v] of byJ) if (v !== 0) throw new Error(`Backup journal ${j} does not balance; restore refused`);
}

/** Replace the active company's data with a backup. */
export async function restoreBackup(data: unknown) {
  validateBackup(data);
  const id = db.companyId;
  db.close();
  await db.delete();
  useCompanyDb('pending');
  const fresh = useCompanyDb(id);
  await fresh.open();
  await fresh.transaction('rw', fresh.tables, async () => {
    for (const t of BACKUP_TABLES) {
      const rows = (data.tables[t] ?? []) as object[];
      if (rows.length) await fresh.table(t).bulkAdd(rows);
    }
  });
  const s = await fresh.settings.get('company');
  if (s) await meta.companies.update(id, { name: s.name });
  await audit('restore', 'company', id, `restored backup exported ${data.exportedAt}`);
}

export async function deleteCompany(id: string) {
  const { TallyoDB } = await import('../db/db');
  if (db.companyId === id) db.close();
  await new TallyoDB(id).delete();
  await meta.companies.delete(id);
}

export function conversionOpeningDate(s: CompanySettings) { return addDays(s.conversionDate, -1); }
