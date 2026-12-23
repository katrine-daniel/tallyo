import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/db';
import { allocate, applyBp, parseMoney, roundHalfAway, fmtMoney } from '../../src/lib/money';
import { cr, dr, compact, postJournal, reverseJournal, validateJournal, LedgerError, loadContext } from '../../src/ledger/engine';
import { balanceSheet, profitAndLoss, trialBalance } from '../../src/ledger/reports';
import { calcDoc, rateFor, splitVat, DEFAULT_VAT_RATES } from '../../src/ledger/vat';
import { updateSettings } from '../../src/services/company';
import { freshCompany } from './helpers';

describe('money', () => {
  it('parses user input into pence', () => {
    expect(parseMoney('1,234.56')).toBe(123456);
    expect(parseMoney('£12')).toBe(1200);
    expect(parseMoney('-3.5')).toBe(-350);
    expect(parseMoney('(10.00)')).toBe(-1000);
    expect(parseMoney('0.005')).toBe(1);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
  });
  it('rounds half away from zero', () => {
    expect(roundHalfAway(2.5)).toBe(3);
    expect(roundHalfAway(-2.5)).toBe(-3);
    expect(roundHalfAway(2.4999999999)).toBe(3); // binary noise of 2.5
    expect(applyBp(1999, 2000)).toBe(400); // 399.8 -> 400
  });
  it('allocates without losing pennies', () => {
    const parts = allocate(1000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(parts.sort()).toEqual([333, 333, 334]);
    expect(allocate(-100, [1, 2]).reduce((a, b) => a + b, 0)).toBe(-100);
  });
  it('formats GBP', () => {
    expect(fmtMoney(123456)).toBe('£1,234.56');
  });
});

describe('VAT', () => {
  it('uses effective-dated rates', () => {
    expect(rateFor(DEFAULT_VAT_RATES, 'S20', '2010-06-01').rateBp).toBe(1750);
    expect(rateFor(DEFAULT_VAT_RATES, 'S20', '2026-06-01').rateBp).toBe(2000);
    expect(() => rateFor(DEFAULT_VAT_RATES, 'XX', '2026-06-01')).toThrow();
  });
  it('splits inclusive and exclusive amounts', () => {
    expect(splitVat(10000, 2000, 'EXCLUSIVE')).toEqual({ net: 10000, vat: 2000 });
    expect(splitVat(12000, 2000, 'INCLUSIVE')).toEqual({ net: 10000, vat: 2000 });
    expect(splitVat(999, 2000, 'INCLUSIVE')).toEqual({ net: 832, vat: 167 }); // 166.5 -> 167
    expect(splitVat(500, 2000, 'NOTAX')).toEqual({ net: 500, vat: 0 });
  });
  it('rounds VAT per line and totals exactly', () => {
    const lines = [
      { id: 'a', description: 'x', qty: 3, unitPrice: 333, accountId: 'acc_4000', taxCode: 'S20' },
      { id: 'b', description: 'y', qty: 1.5, unitPrice: 1999, accountId: 'acc_4000', taxCode: 'R5S', discountBp: 1000 },
    ];
    const c = calcDoc(lines, 'EXCLUSIVE', DEFAULT_VAT_RATES, '2026-03-01');
    expect(c.calcs[0]).toMatchObject({ net: 999, vat: 200 });
    // 1.5 * 19.99 = 29.985 -> 2999; less 10% (299.9 -> 300) = 2699; 5% = 134.95 -> 135
    expect(c.calcs[1]).toMatchObject({ net: 2699, vat: 135 });
    expect(c.total).toBe(999 + 200 + 2699 + 135);
  });
});

describe('ledger engine', () => {
  it('rejects unbalanced journals', async () => {
    await freshCompany();
    const ctx = await loadContext();
    expect(() => validateJournal({ date: '2026-02-01', narration: 'x', source: 'MANUAL', lines: compact([dr('acc_6090', 100), cr('acc_1000', 99)]) }, ctx)).toThrow(/must equal/);
    await expect(postJournal({ date: '2026-02-01', narration: 'bad', source: 'MANUAL', lines: compact([dr('acc_6090', 100), cr('acc_1000', 101)]) })).rejects.toThrow(LedgerError);
    expect(await db.journals.count()).toBe(0);
  });
  it('rejects bad lines', async () => {
    await freshCompany();
    const ctx = await loadContext();
    const base = { date: '2026-02-01', narration: 'x', source: 'MANUAL' as const };
    expect(() => validateJournal({ ...base, lines: [{ accountId: 'acc_6090', debit: 1.5, credit: 0 }, { accountId: 'acc_1000', debit: 0, credit: 1.5 }] }, ctx)).toThrow(/whole pence/);
    expect(() => validateJournal({ ...base, lines: [{ accountId: 'acc_6090', debit: 100, credit: 100 }, { accountId: 'acc_1000', debit: 0, credit: 0 }] }, ctx)).toThrow(/either/);
    expect(() => validateJournal({ ...base, lines: [{ accountId: 'nope', debit: 100, credit: 0 }, { accountId: 'acc_1000', debit: 0, credit: 100 }] }, ctx)).toThrow(/unknown account/);
    expect(() => validateJournal({ ...base, date: '2026-02-30', lines: compact([dr('acc_6090', 1), cr('acc_1000', 1)]) }, ctx)).toThrow(/Invalid/);
    expect(() => validateJournal({ ...base, lines: compact([dr('acc_6090', 1)]) }, ctx)).toThrow(/two lines/);
  });
  it('posts, numbers, and keeps journals immutable', async () => {
    await freshCompany();
    const j = await postJournal({ date: '2026-02-01', narration: 'Office supplies', source: 'MANUAL', lines: compact([dr('acc_6090', 1000), cr('acc_1000', 1000)]) });
    expect(j.number).toBe('J00001');
    await expect(db.journals.update(j.id, { narration: 'hacked' })).rejects.toThrow(/immutable/);
    const line = await db.lines.where('journalId').equals(j.id).first();
    await expect(db.lines.delete(line!.id)).rejects.toThrow(/immutable/);
    await expect(db.lines.update(line!.id, { debit: 5 })).rejects.toThrow(/immutable/);
  });
  it('reverses once and nets to zero', async () => {
    await freshCompany();
    const j = await postJournal({ date: '2026-02-01', narration: 'Rent', source: 'MANUAL', lines: compact([dr('acc_6120', 50000), cr('acc_1000', 50000)]) });
    const r = await reverseJournal(j.id, undefined, 'entered twice');
    expect(r.reversesId).toBe(j.id);
    await expect(reverseJournal(j.id, undefined, 'again')).rejects.toThrow(/already been reversed/);
    await expect(reverseJournal(r.id, undefined, 'rev of rev')).rejects.toThrow(/cannot itself/);
    const lines = await db.lines.toArray();
    const tb = trialBalance(await db.accounts.toArray(), lines, '2026-12-31');
    expect(tb.rows).toHaveLength(0);
  });
  it('blocks posting into locked periods', async () => {
    await freshCompany();
    await updateSettings({ lockDate: '2026-03-31' });
    await expect(postJournal({ date: '2026-03-31', narration: 'late', source: 'MANUAL', lines: compact([dr('acc_6090', 1), cr('acc_1000', 1)]) })).rejects.toThrow(/locked/);
    const ok = await postJournal({ date: '2026-04-01', narration: 'fine', source: 'MANUAL', lines: compact([dr('acc_6090', 1), cr('acc_1000', 1)]) });
    expect(ok.id).toBeTruthy();
  });
  it('blocks VAT lines in filed VAT periods only', async () => {
    await freshCompany();
    await updateSettings({ vatLockDate: '2026-03-31' });
    await expect(postJournal({ date: '2026-03-01', narration: 'vat', source: 'MANUAL', lines: compact([dr('acc_6090', 100, { taxCode: 'S20P' }), dr('acc_2200', 20, { taxCode: 'S20P', vatLine: true }), cr('acc_1000', 120)]) })).rejects.toThrow(/VAT has been filed/);
    await postJournal({ date: '2026-03-01', narration: 'no vat', source: 'MANUAL', lines: compact([dr('acc_6040', 100, { taxCode: 'NOVAT' }), cr('acc_1000', 100)]) });
  });
  it('reports balance: TB and A = L + E', async () => {
    await freshCompany();
    await postJournal({ date: '2025-12-31', narration: 'Opening', source: 'OPENING', lines: compact([dr('acc_1000', 1000000), cr('acc_3000', 100), cr('acc_3900', 999900)]) });
    await postJournal({ date: '2026-02-01', narration: 'Sale', source: 'MANUAL', lines: compact([dr('acc_1000', 12000), cr('acc_4000', 10000, { taxCode: 'S20' }), cr('acc_2200', 2000, { taxCode: 'S20', vatLine: true })]) });
    await postJournal({ date: '2026-02-03', narration: 'Cost', source: 'MANUAL', lines: compact([dr('acc_6120', 3000), cr('acc_1000', 3000)]) });
    const accounts = await db.accounts.toArray();
    const lines = await db.lines.toArray();
    const tb = trialBalance(accounts, lines, '2026-12-31');
    expect(tb.balanced).toBe(true);
    const pl = profitAndLoss(accounts, lines, '2026-01-01', '2026-12-31');
    expect(pl.netProfit).toBe(7000);
    for (const d of ['2025-12-31', '2026-02-01', '2026-02-02', '2026-12-31']) {
      const bs = balanceSheet(accounts, lines, d, '2026-01-01');
      expect(bs.balanced).toBe(true);
    }
  });
});
