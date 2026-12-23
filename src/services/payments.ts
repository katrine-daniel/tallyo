import { db } from '../db/db';
import type { Allocation, Doc, Payment } from '../db/types';
import { uid } from '../lib/id';
import { toBase, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { compact, LedgerError, postJournal, reverseJournal, systemAccounts, type DraftLine } from '../ledger/engine';
import { nextDocNumber, tx } from './company';
import { controlKey, docBalances, KIND_LABEL, POSTABLE, refreshDocStatus } from './docs';

/** Direction of cash for paying a document of this kind: +1 money in, -1 money out. */
export function cashEffect(kind: Doc['kind']): 1 | -1 {
  return kind === 'INV' || kind === 'PCN' ? 1 : -1;
}

export interface AllocationPlan { lines: DraftLine[]; bankEffect: Pence; contactId?: string; docs: Doc[] }

/**
 * Build control-account lines clearing the given allocations.
 * bankEffect is the signed base-currency cash movement implied at the documents' own rates.
 */
export async function planAllocations(allocs: Allocation[]): Promise<AllocationPlan> {
  const sys = await systemAccounts();
  const lines: DraftLine[] = [];
  const docs: Doc[] = [];
  let bankEffect = 0;
  for (const a of allocs) {
    if (!Number.isSafeInteger(a.amount) || a.amount <= 0) throw new LedgerError('Payment amounts must be positive');
    const doc = await db.docs.get(a.docId);
    if (!doc || !POSTABLE.includes(doc.kind)) throw new LedgerError('Document not found');
    if (doc.status === 'DRAFT' || doc.status === 'SUBMITTED') throw new LedgerError(`${doc.number} must be approved before it can be paid`);
    if (doc.status === 'VOIDED') throw new LedgerError(`${doc.number} is voided`);
    const bal = await docBalances(doc);
    if (a.amount > bal.outstanding) throw new LedgerError(`${doc.number}: payment of ${(a.amount / 100).toFixed(2)} exceeds the ${(bal.outstanding / 100).toFixed(2)} due`);
    const clearedBase = a.amount === bal.outstanding ? bal.outstandingBase : toBase(a.amount, doc.rate);
    const effect = cashEffect(doc.kind);
    const control = controlKey(doc.kind) === 'AR' ? sys.AR : sys.AP;
    // cash in clears with a credit on the control account; cash out with a debit
    const debit = effect === 1 ? 0 : clearedBase;
    const credit = effect === 1 ? clearedBase : 0;
    const fx = doc.currency !== 'GBP' ? { currency: doc.currency, fxAmount: effect === 1 ? -a.amount : a.amount } : {};
    lines.push({ accountId: control, debit, credit, contactId: doc.contactId, docId: doc.id, description: `Payment ${KIND_LABEL[doc.kind].toLowerCase()} ${doc.number}`, ...fx });
    bankEffect += effect * clearedBase;
    docs.push(doc);
  }
  return { lines, bankEffect, contactId: docs[0]?.contactId, docs };
}

export interface PaymentInput {
  date: string;
  bankAccountId: string;
  allocations: Allocation[];
  /** Base-currency cash amount (positive). Required when any document is in a foreign currency. */
  bankAmount?: Pence;
  reference?: string;
}

export async function recordPayment(input: PaymentInput): Promise<Payment> {
  return tx(async () => {
    if (input.allocations.length === 0) throw new LedgerError('Nothing to pay');
    const bank = await db.bankAccounts.get(input.bankAccountId);
    if (!bank) throw new LedgerError('Choose a bank account');
    const plan = await planAllocations(input.allocations);
    const foreign = plan.docs.some((d) => d.currency !== 'GBP');
    if (plan.bankEffect === 0) throw new LedgerError('Payment total is zero. Use credit allocation to offset documents.');
    const direction = plan.bankEffect > 0 ? 1 : -1;
    const bankAbs = foreign ? input.bankAmount : Math.abs(plan.bankEffect);
    if (!bankAbs || bankAbs <= 0) throw new LedgerError('Enter the amount that reached the bank in GBP');
    const sys = await systemAccounts();
    const bankDebit = direction * bankAbs;
    const lines: DraftLine[] = [
      { accountId: bank.id, debit: bankDebit > 0 ? bankDebit : 0, credit: bankDebit < 0 ? -bankDebit : 0, contactId: plan.contactId, description: input.reference ?? 'Payment' },
      ...plan.lines,
    ];
    const diff = -(bankDebit - plan.bankEffect); // positive = debit needed (loss)
    if (diff !== 0) lines.push({ accountId: sys.FX_GAIN_LOSS, debit: diff > 0 ? diff : 0, credit: diff < 0 ? -diff : 0, description: 'Realised currency gain/loss' });
    const id = uid('p_');
    const number = await nextDocNumber('PAY');
    const j = await postJournal({ date: input.date, narration: `Payment ${number} ${plan.docs.map((d) => d.number).join(', ')}`, source: 'PAYMENT', sourceId: id, lines: compact(lines) }, { quietAudit: true });
    const payment: Payment = {
      id, date: input.date, bankAccountId: bank.id, contactId: plan.contactId, direction: direction === 1 ? 'IN' : 'OUT',
      amount: bankAbs, allocations: input.allocations, reference: input.reference ?? number, journalId: j.id,
    };
    await db.payments.add(payment);
    for (const d of plan.docs) await refreshDocStatus(d.id);
    await audit('create', 'payment', id, `${number} ${(bankAbs / 100).toFixed(2)} ${payment.direction}`);
    return payment;
  });
}

/** Bank journal line id of a payment (the line on the bank account). */
export async function paymentBankLineId(p: Payment): Promise<string | undefined> {
  const lines = await db.lines.where('journalId').equals(p.journalId).toArray();
  return lines.find((l) => l.accountId === p.bankAccountId)?.id;
}

export async function voidPayment(paymentId: string, reason = 'payment removed'): Promise<void> {
  await tx(async () => {
    const p = await db.payments.get(paymentId);
    if (!p) throw new LedgerError('Payment not found');
    if (p.voided) throw new LedgerError('Payment already removed');
    const lineId = await paymentBankLineId(p);
    if (lineId && (await db.statementLines.filter((s) => s.matchedLineIds.includes(lineId)).count()) > 0) {
      throw new LedgerError('This payment is reconciled. Undo the reconciliation first.');
    }
    await reverseJournal(p.journalId, p.date, reason);
    await db.payments.put({ ...p, voided: true });
    for (const a of p.allocations) await refreshDocStatus(a.docId);
    await audit('void', 'payment', p.id, reason);
  });
}

/** Apply a credit note against an invoice (or supplier credit against a bill). */
export async function allocateCredit(creditId: string, targetId: string, amount: Pence, date: string): Promise<string> {
  return tx(async () => {
    const credit = await db.docs.get(creditId);
    const target = await db.docs.get(targetId);
    if (!credit || !target) throw new LedgerError('Document not found');
    const pairOk = (credit.kind === 'SCN' && target.kind === 'INV') || (credit.kind === 'PCN' && target.kind === 'BILL');
    if (!pairOk) throw new LedgerError('Credit notes can only be applied to invoices of the same side');
    if (credit.contactId !== target.contactId) throw new LedgerError('Credit and document must be for the same contact');
    if (credit.currency !== target.currency) throw new LedgerError('Credit and document must be in the same currency');
    // Reuse allocation planning for both sides: the credit "pays" the target.
    const plan = await planAllocations([{ docId: creditId, amount }, { docId: targetId, amount }]);
    const sys = await systemAccounts();
    const lines = [...plan.lines];
    if (plan.bankEffect !== 0) {
      // different historic rates: difference is a realised FX movement
      const diff = plan.bankEffect;
      lines.push({ accountId: sys.FX_GAIN_LOSS, debit: diff > 0 ? diff : 0, credit: diff < 0 ? -diff : 0, description: 'Currency difference on credit allocation' });
    }
    const j = await postJournal({ date, narration: `Apply ${credit.number} to ${target.number}`, source: 'ALLOCATION', sourceId: creditId, lines }, { quietAudit: true });
    await refreshDocStatus(creditId);
    await refreshDocStatus(targetId);
    await audit('allocate', 'credit', creditId, `${credit.number} → ${target.number} ${(amount / 100).toFixed(2)}`);
    return j.id;
  });
}

/** Remove a credit allocation by reversing its journal. */
export async function removeAllocation(journalId: string) {
  await tx(async () => {
    const lines = await db.lines.where('journalId').equals(journalId).toArray();
    await reverseJournal(journalId, undefined, 'allocation removed');
    for (const id of new Set(lines.map((l) => l.docId).filter(Boolean) as string[])) await refreshDocStatus(id);
  });
}
