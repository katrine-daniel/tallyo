import type { Account, AccountSubtype, AccountType, SystemKey } from '../db/types';

type Row = [code: string, name: string, subtype: AccountSubtype, system?: SystemKey, tax?: string];

const TYPE_OF: Record<AccountSubtype, AccountType> = {
  BANK: 'ASSET', CURRENT_ASSET: 'ASSET', INVENTORY: 'ASSET', FIXED_ASSET: 'ASSET', NONCURRENT_ASSET: 'ASSET',
  CURRENT_LIABILITY: 'LIABILITY', NONCURRENT_LIABILITY: 'LIABILITY', EQUITY: 'EQUITY',
  SALES: 'REVENUE', OTHER_INCOME: 'REVENUE', DIRECT_COSTS: 'EXPENSE', OVERHEADS: 'EXPENSE', DEPRECIATION: 'EXPENSE',
};
export const typeOfSubtype = (s: AccountSubtype) => TYPE_OF[s];

export const SUBTYPE_LABEL: Record<AccountSubtype, string> = {
  BANK: 'Bank', CURRENT_ASSET: 'Current asset', INVENTORY: 'Inventory', FIXED_ASSET: 'Fixed asset', NONCURRENT_ASSET: 'Non-current asset',
  CURRENT_LIABILITY: 'Current liability', NONCURRENT_LIABILITY: 'Non-current liability', EQUITY: 'Equity',
  SALES: 'Sales', OTHER_INCOME: 'Other income', DIRECT_COSTS: 'Direct costs', OVERHEADS: 'Overheads', DEPRECIATION: 'Depreciation',
};

/** UK default chart of accounts (bank accounts are added separately in setup). */
const ROWS: Row[] = [
  ['1100', 'Trade debtors', 'CURRENT_ASSET', 'AR'],
  ['1150', 'Prepayments', 'CURRENT_ASSET'],
  ['1160', 'Other debtors', 'CURRENT_ASSET'],
  ['1200', 'Stock', 'INVENTORY', 'INVENTORY'],
  ['1500', 'Office equipment', 'FIXED_ASSET', undefined, 'S20P'],
  ['1505', 'Office equipment - accumulated depreciation', 'FIXED_ASSET'],
  ['1510', 'Computer equipment', 'FIXED_ASSET', undefined, 'S20P'],
  ['1515', 'Computer equipment - accumulated depreciation', 'FIXED_ASSET'],
  ['1520', 'Vehicles', 'FIXED_ASSET', undefined, 'S20P'],
  ['1525', 'Vehicles - accumulated depreciation', 'FIXED_ASSET'],
  ['1530', 'Fixtures and fittings', 'FIXED_ASSET', undefined, 'S20P'],
  ['1535', 'Fixtures and fittings - accumulated depreciation', 'FIXED_ASSET'],
  ['2100', 'Trade creditors', 'CURRENT_LIABILITY', 'AP'],
  ['2150', 'Accruals', 'CURRENT_LIABILITY'],
  ['2200', 'VAT control', 'CURRENT_LIABILITY', 'VAT'],
  ['2210', 'PAYE and NI payable', 'CURRENT_LIABILITY', 'PAYE_LIABILITY'],
  ['2220', 'Net wages payable', 'CURRENT_LIABILITY', 'NET_WAGES'],
  ['2230', 'Pension contributions payable', 'CURRENT_LIABILITY', 'PENSION_LIABILITY'],
  ['2250', 'Staff expense claims payable', 'CURRENT_LIABILITY', 'EXPENSE_CLAIMS'],
  ['2300', 'Corporation tax payable', 'CURRENT_LIABILITY'],
  ['2400', 'Directors loan account', 'CURRENT_LIABILITY'],
  ['2500', 'Bank loan', 'NONCURRENT_LIABILITY'],
  ['2900', 'Suspense', 'CURRENT_LIABILITY', 'SUSPENSE'],
  ['3000', 'Share capital', 'EQUITY'],
  ['3100', 'Retained earnings', 'EQUITY', 'RETAINED'],
  ['3200', 'Capital introduced', 'EQUITY', 'OWNER_FUNDS'],
  ['3300', 'Dividends paid', 'EQUITY'],
  ['3900', 'Opening balance adjustments', 'EQUITY', 'OPENING_BAL'],
  ['4000', 'Sales - services', 'SALES', 'DEFAULT_SALES', 'S20'],
  ['4010', 'Sales - products', 'SALES', undefined, 'S20'],
  ['4020', 'Sales - export', 'SALES', undefined, 'ZS'],
  ['4100', 'Other income', 'OTHER_INCOME', undefined, 'S20'],
  ['4200', 'Interest received', 'OTHER_INCOME', undefined, 'EXS'],
  ['5000', 'Cost of goods sold', 'DIRECT_COSTS', 'COGS', 'NOVAT'],
  ['5010', 'Purchases', 'DIRECT_COSTS', 'DEFAULT_PURCHASES', 'S20P'],
  ['5100', 'Subcontractors', 'DIRECT_COSTS', undefined, 'S20P'],
  ['5200', 'Carriage and freight', 'DIRECT_COSTS', undefined, 'S20P'],
  ['6000', 'Advertising and marketing', 'OVERHEADS', undefined, 'S20P'],
  ['6010', 'Bank charges', 'OVERHEADS', 'BANK_FEES', 'EXP'],
  ['6020', 'Cleaning', 'OVERHEADS', undefined, 'S20P'],
  ['6030', 'Accountancy and legal fees', 'OVERHEADS', undefined, 'S20P'],
  ['6040', 'Client entertaining', 'OVERHEADS', undefined, 'NOVAT'],
  ['6050', 'Insurance', 'OVERHEADS', undefined, 'EXP'],
  ['6060', 'Software and IT', 'OVERHEADS', undefined, 'S20P'],
  ['6070', 'Heat, light and power', 'OVERHEADS', undefined, 'R5P'],
  ['6080', 'Motor expenses', 'OVERHEADS', undefined, 'S20P'],
  ['6090', 'General office costs', 'OVERHEADS', undefined, 'S20P'],
  ['6100', 'Postage and courier', 'OVERHEADS', undefined, 'ZP'],
  ['6110', 'Printing and stationery', 'OVERHEADS', undefined, 'S20P'],
  ['6120', 'Rent', 'OVERHEADS', undefined, 'S20P'],
  ['6130', 'Repairs and maintenance', 'OVERHEADS', undefined, 'S20P'],
  ['6140', 'Subscriptions and memberships', 'OVERHEADS', undefined, 'S20P'],
  ['6150', 'Phone and internet', 'OVERHEADS', undefined, 'S20P'],
  ['6160', 'Travel and subsistence', 'OVERHEADS', undefined, 'S20P'],
  ['6170', 'Staff training', 'OVERHEADS', undefined, 'S20P'],
  ['6200', 'Salaries and wages', 'OVERHEADS', 'WAGES', 'NOVAT'],
  ['6210', 'Employer NI', 'OVERHEADS', 'EMPLOYER_NI', 'NOVAT'],
  ['6220', 'Employer pension', 'OVERHEADS', 'EMPLOYER_PENSION', 'NOVAT'],
  ['6300', 'Depreciation', 'DEPRECIATION', 'DEPRECIATION', 'NOVAT'],
  ['6400', 'Profit or loss on disposal of assets', 'OVERHEADS', 'DISPOSAL_GAIN_LOSS', 'NOVAT'],
  ['6500', 'Loan interest', 'OVERHEADS', undefined, 'EXP'],
  ['7900', 'Exchange gains and losses', 'OVERHEADS', 'FX_GAIN_LOSS', 'NOVAT'],
  ['8990', 'Rounding', 'OVERHEADS', 'ROUNDING', 'NOVAT'],
  ['9000', 'Corporation tax', 'OVERHEADS', undefined, 'NOVAT'],
];

export function defaultChart(): Account[] {
  return ROWS.map(([code, name, subtype, system, tax]) => ({
    id: `acc_${code}`,
    code,
    name,
    type: TYPE_OF[subtype],
    subtype,
    system,
    defaultTaxCode: tax,
  }));
}

/** Accounts the posting code cannot work without. */
export const REQUIRED_SYSTEM: SystemKey[] = [
  'AR', 'AP', 'VAT', 'RETAINED', 'OPENING_BAL', 'ROUNDING', 'FX_GAIN_LOSS', 'INVENTORY', 'COGS', 'WAGES', 'EMPLOYER_NI',
  'PAYE_LIABILITY', 'NET_WAGES', 'PENSION_LIABILITY', 'EMPLOYER_PENSION', 'SUSPENSE', 'DEFAULT_SALES', 'DEFAULT_PURCHASES',
  'BANK_FEES', 'DEPRECIATION', 'DISPOSAL_GAIN_LOSS', 'OWNER_FUNDS', 'EXPENSE_CLAIMS',
];

/**
 * Parse a chart of accounts CSV with headers: Code,Name,Type[,System,TaxCode].
 * Type is one of the subtype keys or labels (e.g. "Current asset", "OVERHEADS").
 * Missing system accounts are filled from the UK default so posting always works.
 */
export function chartFromCsv(rows: Record<string, string>[]): { accounts: Account[]; errors: string[] } {
  const errors: string[] = [];
  const bySubtype = new Map<string, AccountSubtype>();
  for (const [k, v] of Object.entries(SUBTYPE_LABEL)) {
    bySubtype.set(k.toLowerCase(), k as AccountSubtype);
    bySubtype.set(v.toLowerCase(), k as AccountSubtype);
  }
  const accounts: Account[] = [];
  const codes = new Set<string>();
  rows.forEach((r, i) => {
    const code = (r.Code ?? r.code ?? '').trim();
    const name = (r.Name ?? r.name ?? '').trim();
    const typeRaw = (r.Type ?? r.type ?? '').trim().toLowerCase();
    const subtype = bySubtype.get(typeRaw);
    if (!code || !name) { errors.push(`Row ${i + 2}: code and name are required`); return; }
    if (!subtype) { errors.push(`Row ${i + 2}: unknown type "${typeRaw}"`); return; }
    if (subtype === 'BANK') { errors.push(`Row ${i + 2}: add bank accounts in the Bank accounts step instead`); return; }
    if (codes.has(code)) { errors.push(`Row ${i + 2}: duplicate code ${code}`); return; }
    codes.add(code);
    const system = ((r.System ?? r.system ?? '').trim() || undefined) as SystemKey | undefined;
    accounts.push({ id: `acc_${code}`, code, name, subtype, type: TYPE_OF[subtype], system, defaultTaxCode: (r.TaxCode ?? r.taxcode ?? '').trim() || undefined });
  });
  const have = new Set(accounts.map((a) => a.system).filter(Boolean));
  for (const def of defaultChart()) {
    if (def.system && !have.has(def.system)) {
      let code = def.code;
      while (codes.has(code)) code = String(Number(code) + 1);
      codes.add(code);
      accounts.push({ ...def, id: `acc_${code}`, code });
    }
  }
  return { accounts, errors };
}
