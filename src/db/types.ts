import type { ISODate } from '../lib/dates';
import type { Pence } from '../lib/money';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export type AccountSubtype =
  | 'BANK' | 'CURRENT_ASSET' | 'INVENTORY' | 'FIXED_ASSET' | 'NONCURRENT_ASSET'
  | 'CURRENT_LIABILITY' | 'NONCURRENT_LIABILITY'
  | 'EQUITY'
  | 'SALES' | 'OTHER_INCOME'
  | 'DIRECT_COSTS' | 'OVERHEADS' | 'DEPRECIATION';

/** Accounts the posting code relies on. */
export type SystemKey =
  | 'AR' | 'AP' | 'VAT' | 'RETAINED' | 'CURRENT_EARNINGS_UNUSED' | 'OPENING_BAL' | 'ROUNDING'
  | 'FX_GAIN_LOSS' | 'INVENTORY' | 'COGS' | 'WAGES' | 'EMPLOYER_NI' | 'PAYE_LIABILITY'
  | 'NET_WAGES' | 'PENSION_LIABILITY' | 'EMPLOYER_PENSION' | 'SUSPENSE' | 'DEFAULT_SALES'
  | 'DEFAULT_PURCHASES' | 'BANK_FEES' | 'DEPRECIATION' | 'DISPOSAL_GAIN_LOSS' | 'OWNER_FUNDS' | 'EXPENSE_CLAIMS';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  system?: SystemKey;
  defaultTaxCode?: string;
  description?: string;
  archived?: boolean;
  isBank?: boolean;
}

export type VatKind = 'SALES' | 'PURCHASE' | 'NONE';
export interface VatRate {
  id: string;
  code: string; // e.g. S20, ZS, EXS, S20P ... same code may have several effective-dated rows
  name: string;
  kind: VatKind;
  rateBp: number; // basis points: 2000 = 20%
  effectiveFrom: ISODate;
  effectiveTo?: ISODate; // inclusive; undefined = open-ended
  reverseCharge?: boolean;
}

export interface Address { line1?: string; line2?: string; city?: string; postcode?: string; country?: string }

export type VatScheme = 'STANDARD' | 'CASH' | 'FLAT_RATE';
export type DocKind = 'INV' | 'BILL' | 'QUOTE' | 'SCN' | 'PCN' | 'PO';

export interface Branding {
  accent: string;
  logoDataUrl?: string;
  footer: string;
  showVatNumber: boolean;
  paymentInstructions: string;
}

export interface CompanySettings {
  id: 'company';
  name: string;
  legalName: string;
  industry: string;
  companyNumber?: string;
  address: Address;
  email?: string;
  phone?: string;
  fyEndMonth: number; // 1-12
  fyEndDay: number;
  baseCurrency: string;
  vatRegistered: boolean;
  vatNumber?: string;
  vatScheme: VatScheme;
  vatPeriodMonths: 1 | 3 | 12;
  vatFirstPeriodStart?: ISODate;
  flatRateBp?: number;
  conversionDate: ISODate; // first day of transactions in Tallyo; opening balances dated the day before
  lockDate?: ISODate; // nothing on/before this date may be posted
  vatLockDate?: ISODate; // VAT-bearing lines on/before this date may not be posted (filed returns)
  branding: Branding;
  paymentTermsDays: number;
  billTermsDays: number;
  numbering: Record<DocKind | 'JNL' | 'PAY' | 'ASSET', { prefix: string; next: number; pad: number }>;
  setup: Record<string, boolean>;
  closedYears: ISODate[]; // FY end dates closed
  multiCurrency: boolean;
  isDemo: boolean;
}

export type Role = 'OWNER' | 'ACCOUNTANT' | 'BOOKKEEPER' | 'SALES' | 'READONLY';
export interface User { id: string; name: string; email: string; role: Role; active: boolean }

export interface Contact {
  id: string;
  name: string;
  isCustomer: boolean;
  isSupplier: boolean;
  email?: string;
  phone?: string;
  contactPerson?: string;
  address?: Address;
  vatNumber?: string;
  currency: string;
  paymentTermsDays?: number;
  defaultAccountId?: string;
  defaultTaxCode?: string;
  notes?: string;
  archived?: boolean;
  createdAt: string;
}

export interface Item {
  id: string;
  code: string;
  name: string;
  description?: string;
  sells: boolean;
  buys: boolean;
  salePrice: Pence;
  saleAccountId?: string;
  saleTaxCode?: string;
  purchasePrice: Pence;
  purchaseAccountId?: string;
  purchaseTaxCode?: string;
  tracked: boolean; // inventory tracked: purchases go to Inventory, sales post COGS
  reorderLevel?: number;
  archived?: boolean;
}

export interface StockMove {
  id: string;
  itemId: string;
  date: ISODate;
  qty: number; // positive = in, negative = out
  totalCost: Pence; // signed, matches inventory account movement
  docId?: string;
  journalId: string;
  kind: 'PURCHASE' | 'SALE' | 'ADJUST' | 'OPENING' | 'RETURN';
}

export type JournalSource =
  | 'MANUAL' | 'INVOICE' | 'BILL' | 'SCN' | 'PCN' | 'PAYMENT' | 'ALLOCATION' | 'BANK' | 'TRANSFER'
  | 'EXPENSE' | 'OPENING' | 'DEPRECIATION' | 'ASSET' | 'PAYROLL' | 'VAT' | 'YEAR_END' | 'REVERSAL' | 'INVENTORY';

export interface Journal {
  id: string;
  number: string;
  date: ISODate;
  narration: string;
  source: JournalSource;
  sourceId?: string;
  reversesId?: string; // set on a reversal journal: the journal it cancels
  isClosing?: boolean; // year-end closing entries: excluded from P&L, included in balance sheet
  createdAt: string;
  createdBy: string;
}

export interface JournalLine {
  id: string;
  journalId: string;
  date: ISODate; // denormalised from journal for range queries
  accountId: string;
  debit: Pence; // exactly one of debit/credit is > 0 (or both 0 for memo lines - rejected)
  credit: Pence;
  description?: string;
  contactId?: string;
  docId?: string; // the document this line belongs to (AR/AP sub-ledger key)
  taxCode?: string; // VAT code on net and VAT lines
  vatLine?: boolean; // true when this line is the VAT amount on the VAT account
  projectId?: string;
  currency?: string; // foreign currency of the source document
  fxAmount?: Pence; // signed amount in foreign currency (debit positive)
  isClosing?: boolean;
}

export interface DocLine {
  id: string;
  itemId?: string;
  description: string;
  qty: number;
  unitPrice: Pence; // document currency
  discountBp?: number;
  accountId: string;
  taxCode: string;
  projectId?: string;
}

export type DocStatus =
  | 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'VOIDED'
  | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'INVOICED' | 'BILLED';

export type AmountsAre = 'EXCLUSIVE' | 'INCLUSIVE' | 'NOTAX';

export interface Doc {
  id: string;
  kind: DocKind;
  number: string;
  contactId: string;
  date: ISODate;
  dueDate?: ISODate;
  expiryDate?: ISODate;
  reference?: string;
  currency: string;
  rate: number; // base per 1 unit of currency (1 for GBP)
  amountsAre: AmountsAre;
  lines: DocLine[];
  net: Pence; // doc currency
  vat: Pence;
  total: Pence;
  status: DocStatus;
  journalId?: string;
  notes?: string;
  sourceId?: string; // quote → invoice, PO → bill
  recurringId?: string;
  attachmentIds?: string[];
  sentAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Allocation { docId: string; amount: Pence } // amount in doc currency

export interface Payment {
  id: string;
  date: ISODate;
  bankAccountId: string; // account id of the bank
  contactId?: string;
  direction: 'IN' | 'OUT';
  amount: Pence; // in base currency (GBP bank)
  allocations: Allocation[];
  reference?: string;
  journalId: string;
  voided?: boolean; // metadata only; ledger correction is via reversal journal
}

export interface BankAccount {
  id: string; // same as the ledger Account id
  name: string;
  sortCode?: string;
  accountNumber?: string;
  currency: string;
  feed: 'DEMO' | 'NONE';
  statementOpening: Pence; // statement balance at conversion date
  colour?: string;
}

export interface StatementLine {
  id: string;
  bankAccountId: string;
  date: ISODate;
  description: string;
  reference?: string;
  amount: Pence; // signed: + money in, - money out
  source: 'IMPORT' | 'FEED' | 'SEED' | 'MANUAL';
  importBatch?: string;
  reconciled: 0 | 1;
  matchedLineIds: string[]; // bank-account journal line ids that this statement line is reconciled to
  createdJournalIds: string[]; // journals created from this statement line (reversed on undo)
  reconciledAt?: string;
}

export interface RuleCondition { field: 'description' | 'reference' | 'amount'; op: 'contains' | 'equals' | 'starts' | 'gt' | 'lt'; value: string }
export interface BankRule {
  id: string;
  name: string;
  bankAccountId?: string;
  direction: 'IN' | 'OUT' | 'ANY';
  match: 'ALL' | 'ANY';
  conditions: RuleCondition[];
  accountId: string;
  taxCode: string;
  contactId?: string;
  description?: string;
  priority: number;
  active: boolean;
}

export interface Recurring {
  id: string;
  kind: 'INV' | 'BILL';
  name: string;
  contactId: string;
  lines: DocLine[];
  amountsAre: AmountsAre;
  currency: string;
  everyN: number;
  unit: 'WEEK' | 'MONTH';
  nextDate: ISODate;
  endDate?: ISODate;
  dueDays: number;
  approve: boolean;
  active: boolean;
  reference?: string;
}

export interface FixedAsset {
  id: string;
  number: string;
  name: string;
  assetAccountId: string;
  accumAccountId: string;
  expenseAccountId: string;
  purchaseDate: ISODate;
  cost: Pence;
  residual: Pence;
  method: 'SL' | 'DB' | 'NONE';
  lifeMonths?: number; // SL
  rateBp?: number; // DB annual rate
  depStart: ISODate;
  openingAccum: Pence; // accumulated depreciation brought forward at conversion
  status: 'REGISTERED' | 'DISPOSED';
  disposedDate?: ISODate;
  disposalProceeds?: Pence;
  disposalJournalId?: string;
}

export interface DepreciationEntry { id: string; assetId: string; periodEnd: ISODate; amount: Pence; journalId: string }

export interface Project {
  id: string;
  name: string;
  contactId?: string;
  status: 'ACTIVE' | 'COMPLETED';
  budget: Pence;
  hourlyRate: Pence;
  deadline?: ISODate;
}
export interface TimeEntry {
  id: string;
  projectId: string;
  staff: string;
  date: ISODate;
  minutes: number;
  description: string;
  billable: boolean;
  rate: Pence;
  invoiceId?: string;
}

export interface Budget { id: string; name: string; start: ISODate; lines: { accountId: string; months: Pence[] }[] }

export interface Employee {
  id: string;
  name: string;
  niNumber: string;
  taxCode: string;
  annualSalary: Pence;
  pensionBp: number; // employee contribution
  employerPensionBp: number;
  startDate: ISODate;
  active: boolean;
  role?: string;
}
export interface PayslipLine {
  employeeId: string;
  gross: Pence; paye: Pence; eeNI: Pence; erNI: Pence; eePension: Pence; erPension: Pence; net: Pence;
}
export interface PayRun {
  id: string;
  periodStart: ISODate;
  periodEnd: ISODate;
  payDate: ISODate;
  status: 'DRAFT' | 'POSTED';
  lines: PayslipLine[];
  journalId?: string;
}

export interface VatReturn {
  id: string;
  periodStart: ISODate;
  periodEnd: ISODate;
  boxes: Record<'1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9', Pence>;
  status: 'DRAFT' | 'FILED';
  filedAt?: string;
  receipt?: string;
  journalId?: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  user: string;
  role: Role | 'SYSTEM';
  action: string;
  entity: string;
  entityId?: string;
  details?: string;
}

export interface StoredFile { id: string; name: string; type: string; size: number; dataUrl: string; linkedType?: string; linkedId?: string; createdAt: string }

export interface Currency { code: string; name: string; rate: number; updatedAt: string }

export interface Expense {
  id: string;
  date: ISODate;
  payee: string;
  contactId?: string;
  description: string;
  accountId: string;
  taxCode: string;
  total: Pence; // gross
  paidFrom: string; // bank account id, or EXPENSE_CLAIMS account id
  claimant?: string;
  receiptId?: string;
  journalId: string;
  status: 'POSTED' | 'VOIDED';
  projectId?: string;
}
