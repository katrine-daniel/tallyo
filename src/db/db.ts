import Dexie, { type Table } from 'dexie';
import type {
  Account, AuditEntry, BankAccount, BankRule, Budget, CompanySettings, Contact, Currency, DepreciationEntry, Doc,
  Employee, Expense, FixedAsset, Item, Journal, JournalLine, PayRun, Payment, Project, Recurring, StatementLine,
  StockMove, StoredFile, TimeEntry, User, VatRate, VatReturn,
} from './types';

/** One IndexedDB database per company. */
export class TallyoDB extends Dexie {
  settings!: Table<CompanySettings, string>;
  users!: Table<User, string>;
  accounts!: Table<Account, string>;
  vatRates!: Table<VatRate, string>;
  contacts!: Table<Contact, string>;
  items!: Table<Item, string>;
  stockMoves!: Table<StockMove, string>;
  journals!: Table<Journal, string>;
  lines!: Table<JournalLine, string>;
  docs!: Table<Doc, string>;
  payments!: Table<Payment, string>;
  bankAccounts!: Table<BankAccount, string>;
  statementLines!: Table<StatementLine, string>;
  bankRules!: Table<BankRule, string>;
  recurring!: Table<Recurring, string>;
  assets!: Table<FixedAsset, string>;
  depreciation!: Table<DepreciationEntry, string>;
  projects!: Table<Project, string>;
  time!: Table<TimeEntry, string>;
  budgets!: Table<Budget, string>;
  employees!: Table<Employee, string>;
  payRuns!: Table<PayRun, string>;
  vatReturns!: Table<VatReturn, string>;
  audit!: Table<AuditEntry, string>;
  files!: Table<StoredFile, string>;
  currencies!: Table<Currency, string>;
  expenses!: Table<Expense, string>;

  readonly companyId: string;

  constructor(companyId: string) {
    super(`tallyo_co_${companyId}`);
    this.companyId = companyId;
    this.version(1).stores({
      settings: 'id',
      users: 'id',
      accounts: 'id, code, type, system',
      vatRates: 'id, code',
      contacts: 'id, name',
      items: 'id, code',
      stockMoves: 'id, itemId, date, journalId',
      journals: 'id, number, date, source, sourceId, reversesId',
      lines: 'id, journalId, accountId, date, docId, contactId, projectId',
      docs: 'id, kind, number, contactId, date, status',
      payments: 'id, date, bankAccountId, contactId, journalId',
      bankAccounts: 'id',
      statementLines: 'id, bankAccountId, date, reconciled',
      bankRules: 'id, priority',
      recurring: 'id, kind, nextDate',
      assets: 'id, number',
      depreciation: 'id, assetId, periodEnd',
      projects: 'id',
      time: 'id, projectId, date',
      budgets: 'id',
      employees: 'id',
      payRuns: 'id, periodEnd',
      vatReturns: 'id, periodEnd',
      audit: 'id, at, entity',
      files: 'id, linkedId',
      currencies: 'code',
      expenses: 'id, date',
    });

    // Posted journals and their lines are immutable: corrections are made with reversals.
    const immutable = (name: string) => () => {
      throw new Error(`${name} are immutable once posted. Void or reverse instead.`);
    };
    this.journals.hook('updating', immutable('Journals'));
    this.journals.hook('deleting', immutable('Journals'));
    this.lines.hook('updating', immutable('Journal lines'));
    this.lines.hook('deleting', immutable('Journal lines'));
  }
}

export interface CompanyMeta { id: string; name: string; createdAt: string; plan: PlanId; isDemo: boolean; lastOpened?: string }
export type PlanId = 'STARTER' | 'GROW' | 'PRO' | 'PRACTICE';

class MetaDB extends Dexie {
  companies!: Table<CompanyMeta, string>;
  constructor() {
    super('tallyo_meta');
    this.version(1).stores({ companies: 'id, name' });
  }
}

export const meta = new MetaDB();

/** The active company database. Live binding: importers always see the current instance. */
export let db: TallyoDB = new TallyoDB('pending');

export function useCompanyDb(companyId: string): TallyoDB {
  if (db.companyId !== companyId) {
    if (db.isOpen()) db.close();
    db = new TallyoDB(companyId);
  }
  return db;
}

export const ACTIVE_KEY = 'tallyo.activeCompany';

/** Tables dumped/restored by JSON backup (everything except nothing - full fidelity). */
export const BACKUP_TABLES = [
  'settings', 'users', 'accounts', 'vatRates', 'contacts', 'items', 'stockMoves', 'journals', 'lines', 'docs', 'payments',
  'bankAccounts', 'statementLines', 'bankRules', 'recurring', 'assets', 'depreciation', 'projects', 'time', 'budgets',
  'employees', 'payRuns', 'vatReturns', 'audit', 'files', 'currencies', 'expenses',
] as const;
