/**
 * DEMO payroll. Simplified UK-style PAYE/NI on a non-cumulative monthly basis.
 * Thresholds are illustrative and this must never be used to pay real people.
 */
import { db } from '../db/db';
import type { Employee, PayRun, PayslipLine } from '../db/types';
import { uid } from '../lib/id';
import { roundHalfAway, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { LedgerError, postJournal, reverseJournal, systemAccounts, type DraftLine } from '../ledger/engine';
import { tx } from './company';
import { postBankTransaction } from './bank';

export const DEMO_THRESHOLDS = {
  basicBandAnnual: 3770000, // pence of taxable pay at 20%
  higherLimitAnnual: 12514000,
  eeNiPrimaryAnnual: 1257000,
  eeNiUpperAnnual: 5027000,
  eeNiMainBp: 800,
  eeNiUpperBp: 200,
  erNiSecondaryAnnual: 500000,
  erNiBp: 1500,
};

export function allowanceFromCode(code: string): { allowance: Pence; flat?: number } {
  const c = code.trim().toUpperCase();
  if (c === 'BR') return { allowance: 0, flat: 2000 };
  if (c === 'D0') return { allowance: 0, flat: 4000 };
  if (c === 'NT') return { allowance: 0, flat: 0 };
  const m = /^(\d+)[LMNT]?$/.exec(c);
  return { allowance: m ? Number(m[1]) * 1000 : 1257000 };
}

export function calcPayslip(e: Employee, monthlyGross?: Pence): PayslipLine {
  const T = DEMO_THRESHOLDS;
  const gross = monthlyGross ?? roundHalfAway(e.annualSalary / 12);
  const eePension = roundHalfAway((gross * e.pensionBp) / 10000);
  const erPension = roundHalfAway((gross * e.employerPensionBp) / 10000);
  // Tax (net pay arrangement: pension deducted before tax)
  const taxablePay = gross - eePension;
  const { allowance, flat } = allowanceFromCode(e.taxCode);
  let paye = 0;
  if (flat !== undefined) paye = roundHalfAway((taxablePay * flat) / 10000);
  else {
    const taxable = Math.max(0, taxablePay - allowance / 12);
    const basic = Math.min(taxable, T.basicBandAnnual / 12);
    const higher = Math.min(Math.max(0, taxable - basic), (T.higherLimitAnnual - T.basicBandAnnual) / 12);
    const additional = Math.max(0, taxable - basic - higher);
    paye = roundHalfAway(basic * 0.2 + higher * 0.4 + additional * 0.45);
  }
  const pt = T.eeNiPrimaryAnnual / 12;
  const uel = T.eeNiUpperAnnual / 12;
  const eeNI = roundHalfAway((Math.max(0, Math.min(gross, uel) - pt) * T.eeNiMainBp) / 10000 + (Math.max(0, gross - uel) * T.eeNiUpperBp) / 10000);
  const erNI = roundHalfAway((Math.max(0, gross - T.erNiSecondaryAnnual / 12) * T.erNiBp) / 10000);
  const net = gross - paye - eeNI - eePension;
  return { employeeId: e.id, gross, paye, eeNI, erNI, eePension, erPension, net };
}

export async function draftPayRun(periodStart: string, periodEnd: string, payDate: string): Promise<PayRun> {
  const emps = (await db.employees.toArray()).filter((e) => e.active && e.startDate <= periodEnd);
  if (emps.length === 0) throw new LedgerError('Add an active employee first');
  if (await db.payRuns.where('periodEnd').equals(periodEnd).first()) throw new LedgerError('A pay run already exists for this period');
  const run: PayRun = { id: uid('pr_'), periodStart, periodEnd, payDate, status: 'DRAFT', lines: emps.map((e) => calcPayslip(e)) };
  await db.payRuns.add(run);
  await audit('create', 'pay run', run.id, `${periodStart} to ${periodEnd}`);
  return run;
}

export function payRunTotals(lines: PayslipLine[]) {
  const t = { gross: 0, paye: 0, eeNI: 0, erNI: 0, eePension: 0, erPension: 0, net: 0 };
  for (const l of lines) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += l[k];
  return t;
}

/** Post the pay run journal: wages expense against net pay, HMRC and pension liabilities. */
export async function postPayRun(id: string) {
  return tx(async () => {
    const run = await db.payRuns.get(id);
    if (!run || run.status !== 'DRAFT') throw new LedgerError('Pay run not found or already posted');
    const sys = await systemAccounts();
    const t = payRunTotals(run.lines);
    const lines: DraftLine[] = [
      { accountId: sys.WAGES, debit: t.gross, credit: 0, description: 'Gross pay' },
      { accountId: sys.EMPLOYER_NI, debit: t.erNI, credit: 0, description: 'Employer NI' },
      { accountId: sys.EMPLOYER_PENSION, debit: t.erPension, credit: 0, description: 'Employer pension' },
      { accountId: sys.PAYE_LIABILITY, debit: 0, credit: t.paye + t.eeNI + t.erNI, description: 'PAYE and NI due' },
      { accountId: sys.PENSION_LIABILITY, debit: 0, credit: t.eePension + t.erPension, description: 'Pension due' },
      { accountId: sys.NET_WAGES, debit: 0, credit: t.net, description: 'Net pay due' },
    ].filter((l) => l.debit || l.credit);
    const j = await postJournal({ date: run.payDate, narration: `Payroll ${run.periodStart.slice(0, 7)} (demo)`, source: 'PAYROLL', sourceId: run.id, lines }, { quietAudit: true });
    await db.payRuns.put({ ...run, status: 'POSTED', journalId: j.id });
    await audit('post', 'pay run', run.id, `gross ${(t.gross / 100).toFixed(2)}`);
    return j;
  });
}

export async function deletePayRun(id: string) {
  await tx(async () => {
    const run = await db.payRuns.get(id);
    if (!run) return;
    if (run.journalId) await reverseJournal(run.journalId, undefined, 'pay run reversed');
    await db.payRuns.delete(id);
    await audit('delete', 'pay run', id, run.periodStart);
  });
}

/** Pay a payroll liability from the bank: net wages, HMRC or pension. */
export async function payLiability(kind: 'NET_WAGES' | 'PAYE_LIABILITY' | 'PENSION_LIABILITY', bankAccountId: string, amount: Pence, date: string) {
  const sys = await systemAccounts();
  const label = kind === 'NET_WAGES' ? 'Net wages' : kind === 'PAYE_LIABILITY' ? 'HMRC PAYE/NI' : 'Pension provider';
  return postBankTransaction({ bankAccountId, date, direction: 'OUT', reference: label, amountsAre: 'NOTAX', lines: [{ accountId: sys[kind], taxCode: 'NOVAT', amount, description: label }] }, 'PAYROLL');
}
