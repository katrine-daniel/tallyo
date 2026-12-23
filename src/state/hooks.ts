import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type { Account, Contact, Doc } from '../db/types';
import type { Pence } from '../lib/money';
import { controlKey, docSign } from '../services/docs';

export function useAccounts() {
  return useLiveQuery(async () => {
    const list = await db.accounts.toArray();
    const byId = new Map(list.map((a) => [a.id, a]));
    const bySystem: Record<string, Account> = {};
    for (const a of list) if (a.system) bySystem[a.system] = a;
    return { list, byId, bySystem };
  }, []);
}

export function useContacts() {
  return useLiveQuery(async () => {
    const list = await db.contacts.orderBy('name').toArray();
    return { list, byId: new Map<string, Contact>(list.map((c) => [c.id, c])) };
  }, []);
}

export interface Outstanding { fx: Pence; base: Pence }

/** Outstanding amount for every posted document, derived from control-account journal lines. */
export async function computeOutstanding(): Promise<Map<string, Outstanding>> {
  const accs = await db.accounts.where('system').anyOf('AR', 'AP').toArray();
  const ids = accs.map((a) => a.id);
  const lines = await db.lines.where('accountId').anyOf(ids).toArray();
  const docs = new Map((await db.docs.toArray()).map((d) => [d.id, d]));
  const arId = accs.find((a) => a.system === 'AR')?.id;
  const m = new Map<string, Outstanding>();
  for (const l of lines) {
    if (!l.docId) continue;
    const d = docs.get(l.docId);
    if (!d) continue;
    const natural = (l.accountId === arId ? 1 : -1) * docSign(d.kind);
    const o = m.get(l.docId) ?? { fx: 0, base: 0 };
    o.base += (l.debit - l.credit) * natural;
    o.fx += (l.fxAmount !== undefined ? l.fxAmount : l.debit - l.credit) * natural;
    m.set(l.docId, o);
  }
  return m;
}

export function useOutstanding() {
  return useLiveQuery(computeOutstanding, []);
}

/** Amount due on a document in its own currency (0 for unposted / voided). */
export function dueOf(d: Doc, out: Map<string, Outstanding> | undefined): Pence {
  if (!out || !d.journalId || d.status === 'VOIDED') return 0;
  const o = out.get(d.id);
  if (!o) return 0;
  return d.currency === 'GBP' ? o.base : o.fx;
}

export function isOverdue(d: Doc, out: Map<string, Outstanding> | undefined, today: string): boolean {
  return (d.kind === 'INV' || d.kind === 'BILL') && !!d.dueDate && d.dueDate < today && dueOf(d, out) > 0;
}

export { controlKey };
