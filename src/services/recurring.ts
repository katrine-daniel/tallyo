import { db } from '../db/db';
import type { Doc, Recurring, TimeEntry, Project } from '../db/types';
import { addDays, addMonths, today } from '../lib/dates';
import { uid } from '../lib/id';
import { mulQty } from '../lib/money';
import { audit } from '../ledger/audit';
import { LedgerError, systemAccounts } from '../ledger/engine';
import { getSettings, tx } from './company';
import { approveDoc, saveDoc } from './docs';

export function nextOccurrence(r: Pick<Recurring, 'everyN' | 'unit'>, from: string): string {
  return r.unit === 'WEEK' ? addDays(from, 7 * r.everyN) : addMonths(from, r.everyN);
}

export async function saveRecurring(r: Omit<Recurring, 'id'> & { id?: string }) {
  if (!r.name.trim()) throw new LedgerError('Name the schedule');
  if (!r.contactId) throw new LedgerError('Choose a contact');
  if (r.lines.length === 0) throw new LedgerError('Add at least one line');
  if (r.everyN < 1) throw new LedgerError('Frequency must be at least 1');
  const saved: Recurring = { ...r, id: r.id ?? uid('rec_') };
  await db.recurring.put(saved);
  await audit(r.id ? 'update' : 'create', 'recurring schedule', saved.id, saved.name);
  return saved;
}

/** Generate every document that is due up to asOf. Returns the created documents. */
export async function runRecurring(asOf = today()): Promise<Doc[]> {
  const created: Doc[] = [];
  const due = (await db.recurring.toArray()).filter((r) => r.active && r.nextDate <= asOf);
  for (const r of due) {
    let next = r.nextDate;
    let guard = 0;
    while (next <= asOf && (!r.endDate || next <= r.endDate) && guard++ < 60) {
      const date = next;
      const doc = await tx(async () => {
        const d = await saveDoc({ kind: r.kind, contactId: r.contactId, date, dueDate: addDays(date, r.dueDays), reference: r.reference ?? r.name, currency: r.currency, amountsAre: r.amountsAre, lines: r.lines.map((l) => ({ ...l, id: undefined })), recurringId: r.id });
        return r.approve ? approveDoc(d.id) : d;
      });
      created.push(doc);
      next = nextOccurrence(r, next);
    }
    const active = !(r.endDate && next > r.endDate);
    await db.recurring.put({ ...r, nextDate: next, active });
  }
  if (created.length) await audit('run', 'recurring', undefined, `${created.length} document(s) generated`);
  return created;
}

/* ---------------- Projects & time ---------------- */

export async function saveProject(p: Omit<Project, 'id'> & { id?: string }) {
  if (!p.name.trim()) throw new LedgerError('Name the project');
  const saved: Project = { ...p, id: p.id ?? uid('pj_') };
  await db.projects.put(saved);
  await audit(p.id ? 'update' : 'create', 'project', saved.id, saved.name);
  return saved;
}

export async function logTime(t: Omit<TimeEntry, 'id'> & { id?: string }) {
  if (!t.projectId) throw new LedgerError('Choose a project');
  if (!(t.minutes > 0) || t.minutes > 24 * 60) throw new LedgerError('Enter a duration between 1 minute and 24 hours');
  const saved: TimeEntry = { ...t, id: t.id ?? uid('te_') };
  const prev = t.id ? await db.time.get(t.id) : undefined;
  if (prev?.invoiceId) throw new LedgerError('This time has been invoiced and cannot be changed');
  await db.time.put(saved);
  return saved;
}

/** Turn unbilled billable time on a project into a draft invoice. */
export async function invoiceProjectTime(projectId: string): Promise<Doc> {
  return tx(async () => {
    const p = await db.projects.get(projectId);
    if (!p) throw new LedgerError('Project not found');
    if (!p.contactId) throw new LedgerError('Give the project a customer first');
    const entries = (await db.time.where('projectId').equals(projectId).toArray()).filter((t) => t.billable && !t.invoiceId);
    if (entries.length === 0) throw new LedgerError('No unbilled billable time on this project');
    const s = await getSettings();
    const sys = await systemAccounts();
    const date = today();
    const doc = await saveDoc({
      kind: 'INV', contactId: p.contactId, date, dueDate: addDays(date, s.paymentTermsDays), reference: p.name, amountsAre: 'EXCLUSIVE',
      lines: entries.map((t) => ({ description: `${t.date} ${t.staff}: ${t.description}`, qty: Math.round((t.minutes / 60) * 100) / 100, unitPrice: t.rate, accountId: sys.DEFAULT_SALES, taxCode: 'S20', projectId })),
    });
    for (const t of entries) await db.time.put({ ...t, invoiceId: doc.id });
    await audit('invoice', 'project time', projectId, `${entries.length} entries on ${doc.number}`);
    return doc;
  });
}

export function timeValue(t: TimeEntry) { return mulQty(t.rate, t.minutes / 60); }
