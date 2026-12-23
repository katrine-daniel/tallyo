import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/db';
import { setToday } from '../../src/lib/dates';
import { aged, balanceSheet, profitAndLoss, trialBalance, vatReturn, cashFlow } from '../../src/ledger/reports';
import { closeYear, computeVatReturn, fileVatReturn, postManualJournal, recordExpense, saveContact } from '../../src/services/accounting';
import { disposeAsset, monthlyDepreciation, registerAsset, runDepreciation } from '../../src/services/assets';
import { addStatementLine, bankSummary, importStatement, parseCsv, reconcileMatch, reconcileSplit, reconcileTransfer, undoReconcile, unreconciledBankLines, suggestionsFor, saveRule, applyRule } from '../../src/services/bank';
import { createBankAccount, exportBackup, restoreBackup } from '../../src/services/company';
import { amendPostedDoc, approveDoc, convertQuote, docBalances, saveDoc, voidDoc } from '../../src/services/docs';
import { adjustStock, saveItem, stockPosition } from '../../src/services/inventory';
import { allocateCredit, recordPayment, voidPayment } from '../../src/services/payments';
import { calcPayslip, draftPayRun, postPayRun } from '../../src/services/payroll';
import { runRecurring, saveRecurring } from '../../src/services/recurring';
import { freshCompany } from './helpers';

async function invariants(asAt = '2026-12-31') {
  const accounts = await db.accounts.toArray();
  const lines = await db.lines.toArray();
  const tb = trialBalance(accounts, lines, asAt);
  expect(tb.balanced).toBe(true);
  const bs = balanceSheet(accounts, lines, asAt, '2026-01-01');
  expect(bs.totalAssets).toBe(bs.totalLiabilities + bs.totalEquity);
  const docs = new Map((await db.docs.toArray()).map((d) => [d.id, d]));
  expect(aged('AR', 'acc_1100', lines, docs, asAt).matchesControl).toBe(true);
  expect(aged('AP', 'acc_2100', lines, docs, asAt).matchesControl).toBe(true);
}

let customer: string;
let supplier: string;
let bank: string;

beforeEach(async () => {
  setToday('2026-12-23');
  const c = await freshCompany();
  bank = c.bank.id;
  customer = (await saveContact({ name: 'Acme Customer', isCustomer: true, isSupplier: false, currency: 'GBP' })).id;
  supplier = (await saveContact({ name: 'Widget Supplier', isCustomer: false, isSupplier: true, currency: 'GBP' })).id;
});

const inv = (lines: { qty: number; unitPrice: number; taxCode?: string }[], extra: Record<string, unknown> = {}) =>
  saveDoc({ kind: 'INV', contactId: customer, date: '2026-02-10', dueDate: '2026-03-10', amountsAre: 'EXCLUSIVE', lines: lines.map((l) => ({ description: 'Work', accountId: 'acc_4000', taxCode: l.taxCode ?? 'S20', qty: l.qty, unitPrice: l.unitPrice })), ...extra });

describe('sales workflow', () => {
  it('posts an invoice, part payments and final payment', async () => {
    const d = await approveDoc((await inv([{ qty: 1, unitPrice: 100000 }])).id);
    expect(d.total).toBe(120000);
    let b = await docBalances(d);
    expect(b.outstanding).toBe(120000);
    await recordPayment({ date: '2026-02-20', bankAccountId: bank, allocations: [{ docId: d.id, amount: 50000 }] });
    b = await docBalances((await db.docs.get(d.id))!);
    expect(b.outstanding).toBe(70000);
    expect((await db.docs.get(d.id))!.status).toBe('APPROVED');
    await expect(recordPayment({ date: '2026-02-21', bankAccountId: bank, allocations: [{ docId: d.id, amount: 70001 }] })).rejects.toThrow(/exceeds/);
    await recordPayment({ date: '2026-02-25', bankAccountId: bank, allocations: [{ docId: d.id, amount: 70000 }] });
    expect((await db.docs.get(d.id))!.status).toBe('PAID');
    await invariants();
  });

  it('applies a credit note and keeps AR consistent', async () => {
    const d = await approveDoc((await inv([{ qty: 2, unitPrice: 25000 }])).id); // 600.00 gross
    const cn = await approveDoc((await saveDoc({ kind: 'SCN', contactId: customer, date: '2026-02-15', amountsAre: 'EXCLUSIVE', lines: [{ description: 'Credit', qty: 1, unitPrice: 10000, accountId: 'acc_4000', taxCode: 'S20' }] })).id);
    expect(cn.total).toBe(12000);
    await allocateCredit(cn.id, d.id, 12000, '2026-02-15');
    expect((await docBalances((await db.docs.get(d.id))!)).outstanding).toBe(48000);
    expect((await db.docs.get(cn.id))!.status).toBe('PAID');
    await expect(allocateCredit(cn.id, d.id, 1, '2026-02-16')).rejects.toThrow(/exceeds/);
    const pl = profitAndLoss(await db.accounts.toArray(), await db.lines.toArray(), '2026-01-01', '2026-12-31');
    expect(pl.income.total).toBe(50000 - 10000);
    await invariants();
  });

  it('voids by reversal and refuses to void paid invoices', async () => {
    const d = await approveDoc((await inv([{ qty: 1, unitPrice: 999 }])).id);
    const p = await recordPayment({ date: '2026-02-11', bankAccountId: bank, allocations: [{ docId: d.id, amount: 500 }] });
    await expect(voidDoc(d.id)).rejects.toThrow(/Remove payments/);
    await voidPayment(p.id);
    await voidDoc(d.id, 'mistake');
    expect((await db.docs.get(d.id))!.status).toBe('VOIDED');
    const tb = trialBalance(await db.accounts.toArray(), await db.lines.toArray(), '2026-12-31');
    expect(tb.rows).toHaveLength(0); // everything reversed
    expect(await db.journals.count()).toBe(4); // invoice, payment and their reversals: nothing deleted
  });

  it('rounds VAT per line correctly through to the ledger', async () => {
    const d = await approveDoc((await inv([{ qty: 3, unitPrice: 333 }, { qty: 1, unitPrice: 1 }, { qty: 7, unitPrice: 1429, taxCode: 'R5S' }])).id);
    // 999 -> 199.8 => 200; 1 -> 0.2 => 0; 10003 * 5% = 500.15 => 500
    expect(d.vat).toBe(200 + 0 + 500);
    const lines = await db.lines.where('journalId').equals(d.journalId!).toArray();
    expect(lines.reduce((t, l) => t + l.debit - l.credit, 0)).toBe(0);
    const ar = lines.find((l) => l.accountId === 'acc_1100')!;
    expect(ar.debit).toBe(d.total);
  });

  it('handles inclusive amounts', async () => {
    const d = await approveDoc((await saveDoc({ kind: 'INV', contactId: customer, date: '2026-02-10', amountsAre: 'INCLUSIVE', lines: [{ description: 'Gross', qty: 1, unitPrice: 1000, accountId: 'acc_4000', taxCode: 'S20' }] })).id);
    expect(d.total).toBe(1000);
    expect(d.vat).toBe(167);
    expect(d.net).toBe(833);
  });

  it('amends a posted invoice by reversal and repost', async () => {
    const d = await approveDoc((await inv([{ qty: 1, unitPrice: 10000 }])).id);
    const amended = await amendPostedDoc({ id: d.id, kind: 'INV', contactId: customer, date: '2026-02-10', dueDate: '2026-03-10', amountsAre: 'EXCLUSIVE', lines: [{ description: 'Work', accountId: 'acc_4000', taxCode: 'S20', qty: 2, unitPrice: 10000 }] });
    expect(amended.total).toBe(24000);
    expect(amended.journalId).not.toBe(d.journalId);
    expect((await docBalances(amended)).outstanding).toBe(24000);
    await invariants();
  });

  it('converts a quote to an invoice', async () => {
    const q = await saveDoc({ kind: 'QUOTE', contactId: customer, date: '2026-02-01', amountsAre: 'EXCLUSIVE', lines: [{ description: 'Proposal', qty: 1, unitPrice: 5000, accountId: 'acc_4000', taxCode: 'S20' }] });
    const i = await convertQuote(q.id);
    expect(i.kind).toBe('INV');
    expect(i.total).toBe(6000);
    expect((await db.docs.get(q.id))!.status).toBe('INVOICED');
    expect(await db.journals.count()).toBe(0); // quotes never post
  });
});

describe('foreign currency', () => {
  it('books realised exchange differences on payment', async () => {
    const eur = (await saveContact({ name: 'Euro Client', isCustomer: true, isSupplier: false, currency: 'EUR' })).id;
    const d = await approveDoc((await saveDoc({ kind: 'INV', contactId: eur, date: '2026-03-01', currency: 'EUR', rate: 0.85, amountsAre: 'EXCLUSIVE', lines: [{ description: 'Export', qty: 1, unitPrice: 100000, accountId: 'acc_4020', taxCode: 'ZS' }] })).id);
    const ar = (await db.lines.where('journalId').equals(d.journalId!).toArray()).find((l) => l.accountId === 'acc_1100')!;
    expect(ar.debit).toBe(85000);
    await recordPayment({ date: '2026-03-20', bankAccountId: bank, allocations: [{ docId: d.id, amount: 40000 }], bankAmount: 35000 });
    let b = await docBalances((await db.docs.get(d.id))!);
    expect(b.outstanding).toBe(60000); // EUR
    expect(b.outstandingBase).toBe(51000); // GBP at invoice rate
    await recordPayment({ date: '2026-04-20', bankAccountId: bank, allocations: [{ docId: d.id, amount: 60000 }], bankAmount: 50000 });
    b = await docBalances((await db.docs.get(d.id))!);
    expect(b.outstanding).toBe(0);
    expect(b.outstandingBase).toBe(0);
    const fx = (await db.lines.where('accountId').equals('acc_7900').toArray()).reduce((t, l) => t + l.credit - l.debit, 0);
    expect(fx).toBe(35000 - 34000 + (50000 - 51000)); // +10.00 gain then -10.00 loss
    await invariants();
  });
});

describe('purchases, stock and expenses', () => {
  it('buys and sells tracked stock at average cost', async () => {
    const it = await saveItem({ code: 'W1', name: 'Widget', sells: true, buys: true, salePrice: 1000, saleAccountId: 'acc_4010', saleTaxCode: 'S20', purchasePrice: 400, purchaseAccountId: 'acc_5010', purchaseTaxCode: 'S20P', tracked: true });
    const mk = (qty: number, price: number, date: string) => saveDoc({ kind: 'BILL', contactId: supplier, date, amountsAre: 'EXCLUSIVE', lines: [{ itemId: it.id, description: 'Widget', qty, unitPrice: price, accountId: 'acc_5010', taxCode: 'S20P' }] }).then((d) => approveDoc(d.id));
    await mk(10, 400, '2026-02-01');
    await mk(10, 500, '2026-02-02');
    expect(await stockPosition(it.id)).toMatchObject({ qty: 20, value: 9000 });
    const sale = await saveDoc({ kind: 'INV', contactId: customer, date: '2026-02-05', amountsAre: 'EXCLUSIVE', lines: [{ itemId: it.id, description: 'Widget', qty: 5, unitPrice: 1000, accountId: 'acc_4010', taxCode: 'S20' }] });
    await approveDoc(sale.id);
    expect(await stockPosition(it.id)).toMatchObject({ qty: 15, value: 6750 });
    const cogs = (await db.lines.where('accountId').equals('acc_5000').toArray()).reduce((t, l) => t + l.debit - l.credit, 0);
    expect(cogs).toBe(2250);
    const big = await saveDoc({ kind: 'INV', contactId: customer, date: '2026-02-06', amountsAre: 'EXCLUSIVE', lines: [{ itemId: it.id, description: 'Widget', qty: 50, unitPrice: 1000, accountId: 'acc_4010', taxCode: 'S20' }] });
    await expect(approveDoc(big.id)).rejects.toThrow(/Not enough stock/);
    await adjustStock(it.id, 14, '2026-02-07', 'breakage');
    expect((await stockPosition(it.id)).qty).toBe(14);
    const inv = (await db.lines.where('accountId').equals('acc_1200').toArray()).reduce((t, l) => t + l.debit - l.credit, 0);
    expect(inv).toBe((await stockPosition(it.id)).value);
    await invariants();
  });

  it('records a receipt expense with reclaimable VAT', async () => {
    const e = await recordExpense({ date: '2026-02-03', payee: 'Shop', description: 'Paper', accountId: 'acc_6110', taxCode: 'S20P', total: 1200, paidFrom: bank });
    const lines = await db.lines.where('journalId').equals(e.journalId).toArray();
    expect(lines.find((l) => l.accountId === 'acc_2200')!.debit).toBe(200);
    expect(lines.find((l) => l.accountId === 'acc_6110')!.debit).toBe(1000);
  });

  it('pays a batch of bills', async () => {
    const b1 = await approveDoc((await saveDoc({ kind: 'BILL', contactId: supplier, date: '2026-02-01', amountsAre: 'EXCLUSIVE', lines: [{ description: 'A', qty: 1, unitPrice: 1000, accountId: 'acc_6090', taxCode: 'S20P' }] })).id);
    const b2 = await approveDoc((await saveDoc({ kind: 'BILL', contactId: supplier, date: '2026-02-02', amountsAre: 'EXCLUSIVE', lines: [{ description: 'B', qty: 1, unitPrice: 2000, accountId: 'acc_6090', taxCode: 'S20P' }] })).id);
    const p = await recordPayment({ date: '2026-02-28', bankAccountId: bank, allocations: [{ docId: b1.id, amount: 1200 }, { docId: b2.id, amount: 2400 }] });
    expect(p.amount).toBe(3600);
    expect(p.direction).toBe('OUT');
    expect((await db.docs.get(b2.id))!.status).toBe('PAID');
    await invariants();
  });
});

describe('bank reconciliation', () => {
  it('matches, creates, splits, transfers and undoes', async () => {
    const savings = await createBankAccount({ name: 'Savings', code: '1010' });
    const d = await approveDoc((await inv([{ qty: 1, unitPrice: 10000 }])).id); // 120.00
    const p = await recordPayment({ date: '2026-02-12', bankAccountId: bank, allocations: [{ docId: d.id, amount: 12000 }] });
    // CSV import
    const csv = 'Date,Description,Amount\n12/02/2026,ACME CUSTOMER,120.00\n13/02/2026,COFFEE SHOP,-4.80\n14/02/2026,ACME CUSTOMER INV-0002,240.00\n15/02/2026,TO SAVINGS,-500.00\n15/02/2026,TO SAVINGS,-500.00\n';
    const { rows } = parseCsv(csv);
    const res = await importStatement(bank, rows, { date: 'Date', description: 'Description', amount: 'Amount', dateFormat: 'DMY' });
    expect(res.added).toBe(4);
    expect(res.dupes).toBe(1);
    const stmts = (await db.statementLines.toArray()).sort((a, b) => (a.date < b.date ? -1 : 1));
    // 1) match existing payment
    const sug = await suggestionsFor(stmts[0]);
    expect(sug[0].kind).toBe('line');
    await reconcileMatch(stmts[0].id, sug[0].lineIds!);
    // 2) create via bank rule
    const rule = await saveRule({ name: 'Coffee', direction: 'OUT', match: 'ALL', conditions: [{ field: 'description', op: 'contains', value: 'coffee' }], accountId: 'acc_6040', taxCode: 'NOVAT', priority: 1, active: true });
    expect((await suggestionsFor(stmts[1])).some((s) => s.kind === 'rule')).toBe(true);
    await applyRule(stmts[1].id, rule);
    // 3) split: pay a second invoice partly and code the rest to other income
    const d2 = await approveDoc((await inv([{ qty: 1, unitPrice: 15000 }])).id); // 180.00
    await expect(reconcileSplit(stmts[2].id, [{ type: 'doc', docId: d2.id, amount: 18000 }])).rejects.toThrow(/statement line is 240.00/);
    await reconcileSplit(stmts[2].id, [{ type: 'doc', docId: d2.id, amount: 18000 }, { type: 'account', accountId: 'acc_4100', taxCode: 'S20', amount: 6000, description: 'Extra' }]);
    expect((await db.docs.get(d2.id))!.status).toBe('PAID');
    // 4) transfer
    await reconcileTransfer(stmts[3].id, savings.id);
    let s = await bankSummary(bank);
    expect(s.unreconciledCount).toBe(0);
    expect(s.reconciledLedger).toBe(s.reconciledStatement);
    expect(s.statementBalance).toBe(s.ledgerBalance);
    // undo the split: its journal is reversed and the invoice is open again
    await undoReconcile(stmts[2].id);
    expect((await db.docs.get(d2.id))!.status).toBe('APPROVED');
    s = await bankSummary(bank);
    expect(s.reconciledLedger).toBe(s.reconciledStatement);
    expect(s.unreconciledCount).toBe(1);
    // matched payment cannot be removed while reconciled
    await expect(voidPayment(p.id)).rejects.toThrow(/reconciled/);
    await undoReconcile(stmts[0].id);
    expect((await unreconciledBankLines(bank)).length).toBe(1); // the payment line is open again, not reversed
    await invariants();
  });

  it('refuses mismatched matches', async () => {
    const sl = await addStatementLine(bank, '2026-02-01', 'X', 1000);
    const j = await postManualJournal({ date: '2026-02-01', narration: 'Cash in', lines: [{ accountId: bank, debit: 999, credit: 0 }, { accountId: 'acc_4100', debit: 0, credit: 999 }] });
    const line = (await db.lines.where('journalId').equals(j.id).toArray()).find((l) => l.accountId === bank)!;
    await expect(reconcileMatch(sl.id, [line.id])).rejects.toThrow(/total/);
  });
});

describe('VAT, assets, payroll, recurring and year end', () => {
  it('computes and files a VAT return, then locks VAT periods', async () => {
    await approveDoc((await inv([{ qty: 1, unitPrice: 100000 }])).id);
    await approveDoc((await inv([{ qty: 1, unitPrice: 50000, taxCode: 'ZS' }])).id);
    await recordExpense({ date: '2026-03-03', payee: 'Shop', description: 'Kit', accountId: 'acc_6090', taxCode: 'S20P', total: 6000, paidFrom: bank });
    const { boxes } = await computeVatReturn('2026-01-01', '2026-03-31');
    expect(boxes).toEqual({ 1: 20000, 2: 0, 3: 20000, 4: 1000, 5: 19000, 6: 150000, 7: 5000, 8: 0, 9: 0 });
    await fileVatReturn('2026-01-01', '2026-03-31');
    await expect(approveDoc((await inv([{ qty: 1, unitPrice: 100 }])).id)).rejects.toThrow(/VAT has been filed/);
    await expect(fileVatReturn('2026-01-01', '2026-03-31')).rejects.toThrow(/already/);
  });

  it('depreciates and disposes of assets', async () => {
    expect(monthlyDepreciation({ method: 'SL', cost: 36000, residual: 0, lifeMonths: 36 }, 0)).toBe(1000);
    expect(monthlyDepreciation({ method: 'SL', cost: 36000, residual: 0, lifeMonths: 36 }, 35500)).toBe(500);
    expect(monthlyDepreciation({ method: 'DB', cost: 120000, residual: 0, rateBp: 2500 }, 0)).toBe(2500);
    await postManualJournal({ date: '2026-01-05', narration: 'Buy laptop', lines: [{ accountId: 'acc_1510', debit: 36000, credit: 0 }, { accountId: bank, debit: 0, credit: 36000 }] });
    const a = await registerAsset({ name: 'Laptop', assetAccountId: 'acc_1510', accumAccountId: 'acc_1515', expenseAccountId: 'acc_6300', purchaseDate: '2026-01-05', cost: 36000, residual: 0, method: 'SL', lifeMonths: 36, depStart: '2026-01-05', openingAccum: 0 });
    expect(await runDepreciation('2026-06-30')).toBe(6);
    expect(await runDepreciation('2026-06-30')).toBe(0); // idempotent
    const { gainLoss } = await disposeAsset(a.id, '2026-08-15', 30000, bank);
    // depreciated Jan-Jul = 7000, NBV 29000, proceeds 30000 => gain 1000
    expect(gainLoss).toBe(1000);
    await invariants();
  });

  it('runs demo payroll', async () => {
    const e = { id: 'e1', name: 'A', niNumber: 'QQ123456C', taxCode: '1257L', annualSalary: 3000000, pensionBp: 500, employerPensionBp: 300, startDate: '2025-01-01', active: true };
    const slip = calcPayslip(e);
    expect(slip.gross).toBe(250000);
    expect(slip.net).toBe(slip.gross - slip.paye - slip.eeNI - slip.eePension);
    expect(slip.paye).toBeGreaterThan(0);
    await db.employees.add(e);
    const run = await draftPayRun('2026-01-01', '2026-01-31', '2026-01-28');
    await postPayRun(run.id);
    await invariants();
  });

  it('generates recurring invoices up to today only', async () => {
    await saveRecurring({ kind: 'INV', name: 'Retainer', contactId: customer, lines: [{ id: 'x', description: 'Retainer', qty: 1, unitPrice: 10000, accountId: 'acc_4000', taxCode: 'S20' }], amountsAre: 'EXCLUSIVE', currency: 'GBP', everyN: 1, unit: 'MONTH', nextDate: '2026-10-01', dueDays: 14, approve: true, active: true });
    const docs = await runRecurring('2026-12-23');
    expect(docs).toHaveLength(3);
    expect(docs.every((d) => d.status === 'APPROVED')).toBe(true);
    expect(await runRecurring('2026-12-23')).toHaveLength(0);
  });

  it('closes the year and keeps reports correct', async () => {
    setToday('2027-02-01');
    await approveDoc((await inv([{ qty: 1, unitPrice: 100000 }])).id);
    await recordExpense({ date: '2026-05-01', payee: 'X', description: 'Y', accountId: 'acc_6090', taxCode: 'NOVAT', total: 30000, paidFrom: bank });
    const { profit } = await closeYear('2026-12-31');
    expect(profit).toBe(70000);
    const accounts = await db.accounts.toArray();
    const lines = await db.lines.toArray();
    // P&L for the closed year still shows the trading result (closing entries excluded)
    expect(profitAndLoss(accounts, lines, '2026-01-01', '2026-12-31').netProfit).toBe(70000);
    const bs = balanceSheet(accounts, lines, '2027-01-31', '2027-01-01');
    expect(bs.balanced).toBe(true);
    expect(bs.equityRows.find((r) => r.label === 'Retained earnings')!.amount).toBe(70000);
    expect(bs.equityRows.find((r) => r.label === 'Current year earnings')!.amount).toBe(0);
    await expect(recordExpense({ date: '2026-12-30', payee: 'X', description: 'late', accountId: 'acc_6090', taxCode: 'NOVAT', total: 100, paidFrom: bank })).rejects.toThrow(/locked/);
    await expect(closeYear('2026-12-31')).rejects.toThrow(/already closed/);
    const cf = cashFlow(accounts, lines, '2026-01-01', '2026-12-31');
    expect(cf.reconciles).toBe(true);
  });
});

describe('backup and restore', () => {
  it('round-trips the ledger and refuses tampered backups', async () => {
    await approveDoc((await inv([{ qty: 1, unitPrice: 1000 }])).id);
    const b = await exportBackup();
    const tampered = JSON.parse(JSON.stringify(b));
    tampered.tables.lines[0].debit += 1;
    await expect(restoreBackup(tampered)).rejects.toThrow(/does not balance/);
    await expect(restoreBackup({ foo: 1 })).rejects.toThrow(/not a Tallyo backup/);
    const before = await db.lines.count();
    await restoreBackup(b);
    expect(await db.lines.count()).toBe(before);
    await invariants();
  });
});

describe('VAT report purity', () => {
  it('ignores NOVAT and closing lines', () => {
    const lines = [
      { id: '1', journalId: 'j', date: '2026-01-02', accountId: 'a', debit: 0, credit: 1000, taxCode: 'S20' },
      { id: '2', journalId: 'j', date: '2026-01-02', accountId: 'v', debit: 0, credit: 200, taxCode: 'S20', vatLine: true },
      { id: '3', journalId: 'j', date: '2026-01-02', accountId: 'b', debit: 5000, credit: 0, taxCode: 'NOVAT' },
    ];
    const kinds: Record<string, 'SALES' | 'NONE'> = { S20: 'SALES', NOVAT: 'NONE' };
    const r = vatReturn(lines, (c) => kinds[c], '2026-01-01', '2026-03-31');
    expect(r.boxes[1]).toBe(200);
    expect(r.boxes[6]).toBe(1000);
    expect(r.boxes[7]).toBe(0);
  });
});
