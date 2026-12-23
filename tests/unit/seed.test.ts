import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/db';
import { setToday, addDays } from '../../src/lib/dates';
import { seedDemoCompany } from '../../src/seed/demo';
import { aged, balanceSheet, profitAndLoss, trialBalance, vatReturn } from '../../src/ledger/reports';
import { financialYear } from '../../src/lib/dates';
import { bankSummary } from '../../src/services/bank';
import { getSettings } from '../../src/services/company';
import { docBalances } from '../../src/services/docs';
import { allStockPositions } from '../../src/services/inventory';

const TODAY = '2026-12-23';

describe('demo seed', () => {
  beforeAll(async () => {
    setToday(TODAY);
    const t = Date.now();
    await seedDemoCompany(() => {}, TODAY);
    console.log(`seeded in ${Date.now() - t}ms`);
  }, 300000);

  it('has the required volumes', async () => {
    const contacts = await db.contacts.toArray();
    expect(contacts.filter((c) => c.isCustomer)).toHaveLength(25);
    expect(contacts.filter((c) => c.isSupplier)).toHaveLength(15);
    expect(await db.docs.where('kind').equals('INV').count()).toBe(120);
    expect(await db.docs.where('kind').equals('BILL').count()).toBe(80);
    expect(await db.statementLines.count()).toBe(300);
    expect(await db.items.count()).toBe(20);
    expect(await db.employees.count()).toBe(5);
    expect(await db.assets.count()).toBe(6);
  });

  it('every journal balances and the trial balance balances', async () => {
    const lines = await db.lines.toArray();
    const byJ = new Map<string, number>();
    for (const l of lines) byJ.set(l.journalId, (byJ.get(l.journalId) ?? 0) + l.debit - l.credit);
    for (const v of byJ.values()) expect(v).toBe(0);
    const tb = trialBalance(await db.accounts.toArray(), lines, TODAY);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).toBeGreaterThan(0);
  });

  it('assets = liabilities + equity on every month end and today', async () => {
    const accounts = await db.accounts.toArray();
    const lines = await db.lines.toArray();
    const s = await getSettings();
    const dates = [addDays(s.conversionDate, -1)];
    for (let i = 0; i < 13; i++) dates.push(addDays(s.conversionDate, i * 28));
    dates.push(TODAY);
    for (const d of dates) {
      const bs = balanceSheet(accounts, lines, d, s.conversionDate);
      expect(bs.totalAssets, d).toBe(bs.totalLiabilities + bs.totalEquity);
    }
  });

  it('aged receivables and payables match their control accounts and documents', async () => {
    const lines = await db.lines.toArray();
    const docs = new Map((await db.docs.toArray()).map((d) => [d.id, d]));
    const ar = aged('AR', 'acc_1100', lines, docs, TODAY);
    const ap = aged('AP', 'acc_2100', lines, docs, TODAY);
    expect(ar.matchesControl).toBe(true);
    expect(ap.matchesControl).toBe(true);
    expect(ar.total).toBeGreaterThan(0);
    // sub-ledger: outstanding per document (base) sums to the control balance
    let sumAr = 0;
    for (const d of docs.values()) {
      if ((d.kind === 'INV' || d.kind === 'SCN') && d.journalId && d.status !== 'VOIDED') {
        const b = await docBalances(d);
        sumAr += b.outstandingBase * (d.kind === 'SCN' ? -1 : 1);
      }
    }
    expect(sumAr).toBe(ar.control);
  });

  it('reconciled bank balance matches the statement', async () => {
    const s = await bankSummary('acc_1000');
    expect(s.reconciledLedger).toBe(s.reconciledStatement);
    expect(s.unreconciledCount).toBe(12);
  });

  it('filed VAT returns match their transactions', async () => {
    const rates = await db.vatRates.toArray();
    const kinds = new Map(rates.map((r) => [r.code, r.kind]));
    const lines = await db.lines.toArray();
    const returns = await db.vatReturns.toArray();
    expect(returns.length).toBe(3);
    for (const r of returns) {
      const fresh = vatReturn(lines, (c) => kinds.get(c), r.periodStart, r.periodEnd);
      expect(fresh.boxes).toEqual(r.boxes);
      // box 1 and 4 tie to VAT lines on the VAT control account
      const inPeriod = lines.filter((l) => l.date >= r.periodStart && l.date <= r.periodEnd && l.accountId === 'acc_2200' && l.vatLine);
      const out = inPeriod.filter((l) => kinds.get(l.taxCode!) === 'SALES').reduce((t, l) => t + l.credit - l.debit, 0);
      const inp = inPeriod.filter((l) => kinds.get(l.taxCode!) === 'PURCHASE').reduce((t, l) => t + l.debit - l.credit, 0);
      expect(r.boxes[1]).toBe(out);
      expect(r.boxes[4]).toBe(inp);
      expect(r.boxes[5]).toBe(r.boxes[3] - r.boxes[4]);
    }
  });

  it('inventory sub-ledger matches the stock account', async () => {
    const pos = await allStockPositions();
    const value = [...pos.values()].reduce((t, p) => t + p.value, 0);
    const lines = await db.lines.where('accountId').equals('acc_1200').toArray();
    expect(value).toBe(lines.reduce((t, l) => t + l.debit - l.credit, 0));
    for (const p of pos.values()) expect(p.qty).toBeGreaterThanOrEqual(0);
  });

  it('looks like a plausible, solvent small business', async () => {
    const s = await getSettings();
    const fy = financialYear(TODAY, s.fyEndMonth, s.fyEndDay);
    const [accounts, lines, banks] = await Promise.all([db.accounts.toArray(), db.lines.toArray(), db.bankAccounts.toArray()]);
    const pl = profitAndLoss(accounts, lines, fy.start, TODAY);
    const balances = banks.map((b) => lines.filter((l) => l.accountId === b.id).reduce((t, l) => t + l.debit - l.credit, 0));
    console.log(`sales ${pl.income.total / 100}, net profit ${pl.netProfit / 100}, banks ${balances.map((b) => b / 100).join(' / ')}`);
    expect(pl.netProfit).toBeGreaterThan(0);
    for (const b of balances) expect(b).toBeGreaterThan(0);
  });
});
