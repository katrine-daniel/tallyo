/**
 * Sales and purchase documents: invoices, bills, credit notes, quotes and purchase orders.
 * Posting rules live here; journals are written only through the ledger engine.
 */
import { db } from '../db/db';
import type { Doc, DocKind, DocLine, DocStatus, StockMove } from '../db/types';
import { addDays, today } from '../lib/dates';
import { uid } from '../lib/id';
import { toBase, type Pence } from '../lib/money';
import { audit } from '../ledger/audit';
import { compact, cr, dr, LedgerError, postJournal, reverseJournal, systemAccounts, type DraftLine } from '../ledger/engine';
import { outstandingByDoc, outstandingFxByDoc } from '../ledger/reports';
import { calcDoc } from '../ledger/vat';
import { getSettings, nextDocNumber, tx } from './company';
import { stockPosition } from './inventory';

export const KIND_LABEL: Record<DocKind, string> = {
  INV: 'Invoice', BILL: 'Bill', QUOTE: 'Quote', SCN: 'Credit note', PCN: 'Supplier credit', PO: 'Purchase order',
};
export const POSTABLE: DocKind[] = ['INV', 'BILL', 'SCN', 'PCN'];
export const isSalesKind = (k: DocKind) => k === 'INV' || k === 'SCN' || k === 'QUOTE';

/** +1 when the document increases the control balance in its natural direction (AR debit / AP credit). */
export function docSign(kind: DocKind): 1 | -1 {
  return kind === 'SCN' || kind === 'PCN' ? -1 : 1;
}
/** Control account key for a document kind. */
export function controlKey(kind: DocKind): 'AR' | 'AP' {
  return kind === 'INV' || kind === 'SCN' || kind === 'QUOTE' ? 'AR' : 'AP';
}

export interface DocInput {
  id?: string;
  kind: DocKind;
  contactId: string;
  date: string;
  dueDate?: string;
  expiryDate?: string;
  reference?: string;
  currency?: string;
  rate?: number;
  amountsAre: Doc['amountsAre'];
  lines: Omit<DocLine, 'id'> & { id?: string } extends infer L ? L[] : never;
  notes?: string;
  sourceId?: string;
  recurringId?: string;
  attachmentIds?: string[];
}

function validateInput(d: DocInput) {
  if (!d.contactId) throw new LedgerError('Choose a contact');
  if (!d.date) throw new LedgerError('Enter a date');
  if (d.dueDate && d.dueDate < d.date) throw new LedgerError('Due date cannot be before the document date');
  const lines = d.lines.filter((l) => l.description?.trim() || l.unitPrice);
  if (lines.length === 0) throw new LedgerError('Add at least one line');
  for (const [i, l] of lines.entries()) {
    if (!l.accountId) throw new LedgerError(`Line ${i + 1}: choose an account`);
    if (!Number.isFinite(l.qty) || l.qty === 0) throw new LedgerError(`Line ${i + 1}: quantity must be a non-zero number`);
    if (!Number.isSafeInteger(l.unitPrice)) throw new LedgerError(`Line ${i + 1}: price must be whole pence`);
    if (l.unitPrice < 0 || l.qty < 0) throw new LedgerError(`Line ${i + 1}: use a credit note for negative amounts`);
  }
  if (d.currency && d.currency !== 'GBP' && !(d.rate && d.rate > 0)) throw new LedgerError('Enter an exchange rate');
}

/** Create or update a draft (or an unposted quote/PO). Returns the saved document. */
export async function saveDoc(input: DocInput): Promise<Doc> {
  validateInput(input);
  return tx(async () => {
    const rates = await db.vatRates.toArray();
    const lines: DocLine[] = input.lines
      .filter((l) => l.description?.trim() || l.unitPrice)
      .map((l) => ({ ...l, id: l.id ?? uid('dl_'), description: l.description?.trim() || '' }));
    const calc = calcDoc(lines, input.amountsAre, rates, input.date);
    const existing = input.id ? await db.docs.get(input.id) : undefined;
    if (existing && POSTABLE.includes(existing.kind) && existing.status !== 'DRAFT' && existing.status !== 'SUBMITTED') {
      throw new LedgerError('Only drafts can be edited directly. Use "Edit" on an approved document to re-post it.');
    }
    const now = new Date().toISOString();
    const currency = input.currency ?? 'GBP';
    const doc: Doc = {
      id: existing?.id ?? uid('d_'),
      kind: input.kind,
      number: existing?.number ?? (await nextDocNumber(input.kind)),
      contactId: input.contactId,
      date: input.date,
      dueDate: input.dueDate,
      expiryDate: input.expiryDate,
      reference: input.reference,
      currency,
      rate: currency === 'GBP' ? 1 : input.rate ?? 1,
      amountsAre: input.amountsAre,
      lines,
      net: calc.net,
      vat: calc.vat,
      total: calc.total,
      status: existing?.status ?? 'DRAFT',
      notes: input.notes,
      sourceId: input.sourceId ?? existing?.sourceId,
      recurringId: input.recurringId ?? existing?.recurringId,
      attachmentIds: input.attachmentIds ?? existing?.attachmentIds,
      sentAt: existing?.sentAt,
      journalId: existing?.journalId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await db.docs.put(doc);
    await audit(existing ? 'update' : 'create', KIND_LABEL[doc.kind].toLowerCase(), doc.id, `${doc.number}`);
    return doc;
  });
}

/** Build the journal lines for a postable document (base currency). */
async function buildDocJournal(doc: Doc): Promise<{ lines: DraftLine[]; stock: Omit<StockMove, 'id' | 'journalId'>[] }> {
  const sys = await systemAccounts();
  const rates = await db.vatRates.toArray();
  const calc = calcDoc(doc.lines, doc.amountsAre, rates, doc.date);
  const sales = doc.kind === 'INV' || doc.kind === 'SCN';
  const control = sales ? sys.AR : sys.AP;
  const sign = docSign(doc.kind);
  const foreign = doc.currency !== 'GBP';
  const common = { contactId: doc.contactId, docId: doc.id };
  const lines: DraftLine[] = [];
  const stock: Omit<StockMove, 'id' | 'journalId'>[] = [];
  let baseTotal = 0;
  const vatByCode = new Map<string, Pence>();
  const items = new Map((await db.items.toArray()).map((i) => [i.id, i]));

  for (const [i, l] of doc.lines.entries()) {
    const c = calc.calcs[i];
    const net = toBase(c.net, doc.rate);
    const vat = toBase(c.vat, doc.rate);
    baseTotal += net + vat;
    if (vat) vatByCode.set(l.taxCode, (vatByCode.get(l.taxCode) ?? 0) + vat);
    const item = l.itemId ? items.get(l.itemId) : undefined;
    const meta = { ...common, taxCode: doc.amountsAre === 'NOTAX' ? undefined : l.taxCode, description: l.description, projectId: l.projectId };
    if (sales) {
      // revenue: credit for invoices, debit for credit notes
      lines.push(cr(l.accountId, net * sign, meta)!);
      if (item?.tracked) {
        const pos = await stockPosition(item.id);
        if (sign === 1) {
          if (pos.qty < l.qty) throw new LedgerError(`Not enough stock of ${item.code} (${pos.qty} on hand, ${l.qty} needed)`);
          const cost = pos.qty === 0 ? 0 : Math.round((pos.value * l.qty) / pos.qty);
          lines.push(dr(sys.COGS, cost, { ...common, description: `Cost of ${item.code}`, projectId: l.projectId })!, cr(sys.INVENTORY, cost, { ...common, description: `Stock out ${item.code}` })!);
          stock.push({ itemId: item.id, date: doc.date, qty: -l.qty, totalCost: -cost, docId: doc.id, kind: 'SALE' });
        } else {
          const unit = pos.qty > 0 ? pos.value / pos.qty : item.purchasePrice;
          const cost = Math.round(unit * l.qty);
          lines.push(dr(sys.INVENTORY, cost, { ...common, description: `Stock returned ${item.code}` })!, cr(sys.COGS, cost, { ...common, description: `Cost reversal ${item.code}` })!);
          stock.push({ itemId: item.id, date: doc.date, qty: l.qty, totalCost: cost, docId: doc.id, kind: 'RETURN' });
        }
      }
    } else {
      const account = item?.tracked ? sys.INVENTORY : l.accountId;
      lines.push(dr(account, net * sign, meta)!);
      if (item?.tracked) stock.push({ itemId: item.id, date: doc.date, qty: l.qty * sign, totalCost: net * sign, docId: doc.id, kind: sign === 1 ? 'PURCHASE' : 'RETURN' });
    }
  }
  for (const [code, vat] of vatByCode) {
    lines.push((sales ? cr : dr)(sys.VAT, vat * sign, { ...common, taxCode: code, vatLine: true, description: `VAT ${code}` })!);
  }
  const fx = foreign ? { currency: doc.currency, fxAmount: (sales ? 1 : -1) * doc.total * sign } : {};
  lines.push((sales ? dr : cr)(control, baseTotal * sign, { ...common, ...fx, description: `${KIND_LABEL[doc.kind]} ${doc.number}` })!);
  return { lines: compact(lines), stock };
}

/** Approve a document: posts its journal (invoices, bills, credit notes) or marks quotes sent / POs approved. */
export async function approveDoc(id: string): Promise<Doc> {
  return tx(async () => {
    const doc = await db.docs.get(id);
    if (!doc) throw new LedgerError('Document not found');
    if (doc.kind === 'QUOTE') return setStatus(doc, 'SENT');
    if (doc.kind === 'PO') return setStatus(doc, 'APPROVED');
    if (doc.status !== 'DRAFT' && doc.status !== 'SUBMITTED') throw new LedgerError(`${doc.number} is already ${doc.status.toLowerCase()}`);
    if (doc.total === 0) throw new LedgerError('Cannot approve a zero-value document');
    const { lines, stock } = await buildDocJournal(doc);
    const j = await postJournal({ date: doc.date, narration: `${KIND_LABEL[doc.kind]} ${doc.number}`, source: doc.kind === 'INV' ? 'INVOICE' : doc.kind === 'BILL' ? 'BILL' : doc.kind, sourceId: doc.id, lines }, { quietAudit: true });
    for (const s of stock) await db.stockMoves.add({ ...s, id: uid('sm_'), journalId: j.id });
    const updated: Doc = { ...doc, status: 'APPROVED', journalId: j.id, updatedAt: new Date().toISOString() };
    await db.docs.put(updated);
    await audit('approve', KIND_LABEL[doc.kind].toLowerCase(), doc.id, `${doc.number} posted as ${j.number}`);
    if (doc.sourceId) {
      const src = await db.docs.get(doc.sourceId);
      if (src?.kind === 'PO') await db.docs.put({ ...src, status: 'BILLED' });
    }
    return updated;
  });
}

async function setStatus(doc: Doc, status: DocStatus): Promise<Doc> {
  const updated = { ...doc, status, updatedAt: new Date().toISOString() };
  await db.docs.put(updated);
  await audit(status.toLowerCase(), KIND_LABEL[doc.kind].toLowerCase(), doc.id, doc.number);
  return updated;
}

export async function setQuoteStatus(id: string, status: 'ACCEPTED' | 'DECLINED' | 'SENT') {
  const doc = await db.docs.get(id);
  if (!doc || doc.kind !== 'QUOTE') throw new LedgerError('Quote not found');
  return setStatus(doc, status);
}

/** Amounts paid or credited against a document, from journal lines. */
export async function docBalances(doc: Doc): Promise<{ outstanding: Pence; outstandingBase: Pence; paid: Pence }> {
  if (!POSTABLE.includes(doc.kind) || !doc.journalId || doc.status === 'VOIDED') return { outstanding: doc.status === 'VOIDED' ? 0 : doc.total, outstandingBase: 0, paid: 0 };
  const sys = await systemAccounts();
  const lines = await db.lines.where('docId').equals(doc.id).toArray();
  const control = controlKey(doc.kind) === 'AR' ? sys.AR : sys.AP;
  const natural = (controlKey(doc.kind) === 'AR' ? 1 : -1) * docSign(doc.kind) as 1 | -1;
  const fx = outstandingFxByDoc(control, lines, natural).get(doc.id) ?? 0;
  const base = outstandingByDoc(control, lines, natural).get(doc.id) ?? 0;
  const outstanding = doc.currency === 'GBP' ? base : fx;
  return { outstanding, outstandingBase: base, paid: doc.total - outstanding };
}

/** Recompute PAID/APPROVED status from the ledger. */
export async function refreshDocStatus(docId: string) {
  const doc = await db.docs.get(docId);
  if (!doc || !POSTABLE.includes(doc.kind) || doc.status === 'VOIDED' || doc.status === 'DRAFT' || doc.status === 'SUBMITTED') return;
  const { outstanding } = await docBalances(doc);
  const status: DocStatus = outstanding === 0 ? 'PAID' : 'APPROVED';
  if (status !== doc.status) await db.docs.put({ ...doc, status, updatedAt: new Date().toISOString() });
}

/** Void a document. Drafts are deleted; posted documents are reversed (never edited). */
export async function voidDoc(id: string, reason = 'voided', reversalDate?: string): Promise<void> {
  await tx(async () => {
    const doc = await db.docs.get(id);
    if (!doc) throw new LedgerError('Document not found');
    if (doc.status === 'DRAFT' || doc.status === 'SUBMITTED' || !POSTABLE.includes(doc.kind)) {
      if (!POSTABLE.includes(doc.kind)) { await setStatus(doc, 'VOIDED'); return; }
      await db.docs.delete(id);
      await audit('delete', KIND_LABEL[doc.kind].toLowerCase(), id, `draft ${doc.number} deleted`);
      return;
    }
    if (doc.status === 'VOIDED') throw new LedgerError('Already voided');
    const { paid } = await docBalances(doc);
    if (paid !== 0) throw new LedgerError('Remove payments and credit allocations before voiding');
    const rev = await reverseJournal(doc.journalId!, reversalDate, `${doc.number} ${reason}`);
    const moves = await db.stockMoves.where('journalId').equals(doc.journalId!).toArray();
    for (const m of moves) await db.stockMoves.add({ ...m, id: uid('sm_'), qty: -m.qty, totalCost: -m.totalCost, journalId: rev.id, date: rev.date, kind: 'ADJUST' });
    await db.docs.put({ ...doc, status: 'VOIDED', updatedAt: new Date().toISOString() });
    await audit('void', KIND_LABEL[doc.kind].toLowerCase(), id, `${doc.number}: ${reason}`);
  });
}

/** Edit an approved, unpaid document: reverse its journal and post a new one (history kept). */
export async function amendPostedDoc(input: DocInput & { id: string }): Promise<Doc> {
  validateInput(input);
  return tx(async () => {
    const doc = await db.docs.get(input.id);
    if (!doc || !doc.journalId) throw new LedgerError('Document not found or not posted');
    const { paid } = await docBalances(doc);
    if (paid !== 0) throw new LedgerError('This document has payments. Remove them first or raise a credit note.');
    const rev = await reverseJournal(doc.journalId, doc.date, `${doc.number} amended`);
    const moves = await db.stockMoves.where('journalId').equals(doc.journalId).toArray();
    for (const m of moves) await db.stockMoves.add({ ...m, id: uid('sm_'), qty: -m.qty, totalCost: -m.totalCost, journalId: rev.id, kind: 'ADJUST' });
    await db.docs.put({ ...doc, status: 'DRAFT', journalId: undefined });
    await saveDoc(input);
    return approveDoc(doc.id);
  });
}

export async function convertQuote(quoteId: string): Promise<Doc> {
  return tx(async () => {
    const q = await db.docs.get(quoteId);
    if (!q || q.kind !== 'QUOTE') throw new LedgerError('Quote not found');
    if (q.status === 'INVOICED') throw new LedgerError('Quote already invoiced');
    const s = await getSettings();
    const contact = await db.contacts.get(q.contactId);
    const date = today();
    const inv = await saveDoc({
      kind: 'INV', contactId: q.contactId, date, dueDate: addDays(date, contact?.paymentTermsDays ?? s.paymentTermsDays),
      reference: q.reference ?? q.number, currency: q.currency, rate: q.rate, amountsAre: q.amountsAre,
      lines: q.lines.map((l) => ({ ...l, id: undefined })), notes: q.notes, sourceId: q.id,
    });
    await setStatus(q, 'INVOICED');
    return inv;
  });
}

export async function convertPO(poId: string): Promise<Doc> {
  return tx(async () => {
    const po = await db.docs.get(poId);
    if (!po || po.kind !== 'PO') throw new LedgerError('Purchase order not found');
    if (po.status === 'BILLED') throw new LedgerError('Purchase order already billed');
    const s = await getSettings();
    const date = today();
    return saveDoc({
      kind: 'BILL', contactId: po.contactId, date, dueDate: addDays(date, s.billTermsDays), reference: po.number,
      currency: po.currency, rate: po.rate, amountsAre: po.amountsAre, lines: po.lines.map((l) => ({ ...l, id: undefined })), sourceId: po.id,
    });
  });
}

/** Copy a document as a new draft. */
export async function duplicateDoc(id: string): Promise<Doc> {
  const d = await db.docs.get(id);
  if (!d) throw new LedgerError('Document not found');
  const date = today();
  const s = await getSettings();
  return saveDoc({
    kind: d.kind, contactId: d.contactId, date, dueDate: d.dueDate ? addDays(date, d.kind === 'BILL' ? s.billTermsDays : s.paymentTermsDays) : undefined,
    reference: d.reference, currency: d.currency, rate: d.rate, amountsAre: d.amountsAre, lines: d.lines.map((l) => ({ ...l, id: undefined })), notes: d.notes,
  });
}

export async function markSent(id: string) {
  const d = await db.docs.get(id);
  if (!d) return;
  await db.docs.put({ ...d, sentAt: new Date().toISOString(), status: d.kind === 'QUOTE' && d.status === 'DRAFT' ? 'SENT' : d.status });
  await audit('send', KIND_LABEL[d.kind].toLowerCase(), id, `${d.number} emailed (demo, nothing sent)`);
}
