import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { AmountsAre, Doc, DocKind, DocLine } from '../db/types';
import { addDays, today } from '../lib/dates';
import { uid } from '../lib/id';
import { fmtMoney } from '../lib/money';
import { calcDoc } from '../ledger/vat';
import { amendPostedDoc, approveDoc, isSalesKind, KIND_LABEL, saveDoc, type DocInput } from '../services/docs';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { AccountSelect, ContactSelect, ErrorBox, Field, Loading, MoneyInput, PageHeader, ReadOnlyNotice, SelectField, TaxSelect, TextField } from '../ui/kit';
import { ContactModal } from './Contacts';
import { KINDS, kindPerm } from './DocList';
import NotFound from './NotFound';

type EditLine = Omit<DocLine, 'id'> & { id: string };

const blankLine = (kind: DocKind, taxCode?: string, accountId?: string): EditLine => ({
  id: uid('dl_'), description: '', qty: 1, unitPrice: 0,
  accountId: accountId ?? (isSalesKind(kind) ? 'acc_4000' : 'acc_5010'), taxCode: taxCode ?? (isSalesKind(kind) ? 'S20' : 'S20P'),
});

export default function DocEdit() {
  const { kind: k, id } = useParams();
  const kind = k as DocKind;
  const [params] = useSearchParams();
  const existing = useLiveQuery(async () => (id ? (await db.docs.get(id)) ?? null : null), [id]);
  if (!KINDS.includes(kind)) return <NotFound />;
  if (id && existing === undefined) return <Loading />;
  if (id && !existing) return <NotFound />;
  return <Editor key={id ?? 'new'} kind={kind} existing={existing ?? undefined} presetContact={params.get('contact') ?? undefined} />;
}

function Editor({ kind, existing, presetContact }: { kind: DocKind; existing?: Doc; presetContact?: string }) {
  const { settings, can, mode } = useApp();
  const nav = useNavigate();
  const { run, busy } = useAction();
  const sales = isSalesKind(kind);
  const t = today();
  const [contactId, setContactId] = useState(existing?.contactId ?? presetContact ?? '');
  const [date, setDate] = useState(existing?.date ?? t);
  const [dueDate, setDueDate] = useState(existing?.dueDate ?? (kind === 'INV' || kind === 'BILL' ? addDays(t, kind === 'INV' ? settings?.paymentTermsDays ?? 30 : settings?.billTermsDays ?? 30) : ''));
  const [expiry, setExpiry] = useState(existing?.expiryDate ?? (kind === 'QUOTE' ? addDays(t, 30) : ''));
  const [reference, setReference] = useState(existing?.reference ?? '');
  const [currency, setCurrency] = useState(existing?.currency ?? 'GBP');
  const [rate, setRate] = useState(String(existing?.rate ?? 1));
  const [amountsAre, setAmountsAre] = useState<AmountsAre>(existing?.amountsAre ?? 'EXCLUSIVE');
  const [lines, setLines] = useState<EditLine[]>(existing?.lines.map((l) => ({ ...l })) ?? [blankLine(kind)]);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [attachments, setAttachments] = useState<string[]>(existing?.attachmentIds ?? []);
  const [newContact, setNewContact] = useState(false);
  const [error, setError] = useState('');

  const items = useLiveQuery(() => db.items.toArray(), []);
  const contact = useLiveQuery(async () => (contactId ? await db.contacts.get(contactId) : undefined), [contactId]);
  const currencies = useLiveQuery(() => db.currencies.toArray(), []);
  const rates = useLiveQuery(() => db.vatRates.toArray(), []);
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const files = useLiveQuery(() => db.files.bulkGet(attachments), [attachments]);

  // contact defaults: currency, terms, default account
  useEffect(() => {
    if (!contact || existing) return;
    setCurrency(contact.currency);
    const terms = contact.paymentTermsDays ?? (kind === 'BILL' ? settings?.billTermsDays : settings?.paymentTermsDays) ?? 30;
    if (kind === 'INV' || kind === 'BILL') setDueDate(addDays(date, terms));
    if (contact.defaultAccountId || contact.defaultTaxCode) setLines((ls) => ls.map((l) => (l.description || l.unitPrice ? l : { ...l, accountId: contact.defaultAccountId ?? l.accountId, taxCode: contact.defaultTaxCode && (sales ? !contact.defaultTaxCode.endsWith('P') : contact.defaultTaxCode.endsWith('P') || contact.defaultTaxCode === 'NOVAT') ? contact.defaultTaxCode : l.taxCode })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact?.id]);
  useEffect(() => {
    if (existing && currency === existing.currency) return;
    const c = currencies?.find((x) => x.code === currency);
    if (c) setRate(String(c.rate));
  }, [currency, currencies, existing]);

  const calc = useMemo(() => {
    try { return rates ? calcDoc(lines.map((l) => ({ ...l, qty: Number(l.qty) || 0 })), amountsAre, rates, date) : null; } catch (e) { return { error: (e as Error).message } as const; }
  }, [lines, amountsAre, rates, date]);

  if (!can(kindPerm(kind))) return <div><PageHeader title={`New ${KIND_LABEL[kind].toLowerCase()}`} /><ReadOnlyNotice /></div>;
  if (existing && existing.status === 'VOIDED') return <div><PageHeader title={existing.number} /><ErrorBox error="Voided documents cannot be edited." /></div>;
  const posted = !!existing?.journalId;

  const update = (i: number, patch: Partial<EditLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pickItem = (i: number, itemId: string) => {
    const it = items?.find((x) => x.id === itemId);
    if (!it) { update(i, { itemId: undefined }); return; }
    update(i, sales
      ? { itemId, description: it.name, unitPrice: it.salePrice, accountId: it.saleAccountId ?? 'acc_4000', taxCode: contact && contact.currency !== 'GBP' ? 'ZS' : it.saleTaxCode ?? 'S20' }
      : { itemId, description: it.name, unitPrice: it.purchasePrice, accountId: it.tracked ? 'acc_1200' : it.purchaseAccountId ?? 'acc_5010', taxCode: it.purchaseTaxCode ?? 'S20P' });
  };

  const input = (): DocInput => ({
    kind, contactId, date, dueDate: dueDate || undefined, expiryDate: expiry || undefined, reference: reference || undefined,
    currency, rate: Number(rate), amountsAre, lines: lines.map((l) => ({ ...l, qty: Number(l.qty) })), notes: notes || undefined, attachmentIds: attachments,
  });

  const save = (approve: boolean) => run(async () => {
    setError('');
    try {
      let d: Doc;
      if (posted) d = await amendPostedDoc({ ...input(), id: existing!.id });
      else {
        d = await saveDoc({ ...input(), id: existing?.id });
        if (approve) d = await approveDoc(d.id);
      }
      nav(`/docs/${kind}/${d.id}`);
    } catch (e) { setError((e as Error).message); throw e; }
  }, posted ? 'Document re-posted' : approve ? `${KIND_LABEL[kind]} approved` : 'Draft saved');

  const vatByCode = new Map<string, number>();
  if (calc && !('error' in calc)) calc.calcs.forEach((c, i) => { if (c.vat) vatByCode.set(lines[i].taxCode, (vatByCode.get(lines[i].taxCode) ?? 0) + c.vat); });

  const approveLabel = kind === 'QUOTE' ? 'Save & mark sent' : kind === 'PO' ? 'Save & approve' : 'Save & approve';
  return (
    <div>
      <PageHeader title={existing ? `Edit ${existing.number}` : `New ${KIND_LABEL[kind].toLowerCase()}`} back={{ to: existing ? `/docs/${kind}/${existing.id}` : `/docs/${kind}`, label: existing ? existing.number : 'Back' }}
        subtitle={posted ? 'This document is posted. Saving reverses the original journal and posts a corrected one; the history is kept.' : undefined} />
      {error && <div className="mb-4"><ErrorBox error={error} /></div>}
      <div className="card p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={sales ? 'Customer *' : 'Supplier *'} className="sm:col-span-2" htmlFor="doc-contact">
            <div className="flex gap-2">
              <ContactSelect id="doc-contact" value={contactId} onChange={setContactId} role={sales ? 'customer' : 'supplier'} />
              <button type="button" className="btn-secondary px-3" onClick={() => setNewContact(true)} aria-label="Add new contact"><Icon name="plus" className="h-4 w-4" /></button>
            </div>
          </Field>
          <TextField label="Date" type="date" value={date} onChange={setDate} required />
          {(kind === 'INV' || kind === 'BILL') && <TextField label="Due date" type="date" value={dueDate} onChange={setDueDate} />}
          {kind === 'QUOTE' && <TextField label="Expiry" type="date" value={expiry} onChange={setExpiry} />}
          <TextField label="Reference" value={reference} onChange={setReference} placeholder={sales ? 'Customer PO or job' : 'Supplier invoice no.'} />
          <SelectField label="Amounts are" value={amountsAre} onChange={(v) => setAmountsAre(v as AmountsAre)} options={[{ value: 'EXCLUSIVE', label: 'Tax exclusive' }, { value: 'INCLUSIVE', label: 'Tax inclusive' }, { value: 'NOTAX', label: 'No tax' }]} />
          {(mode === 'PRO' || currency !== 'GBP') && <SelectField label="Currency" value={currency} onChange={setCurrency} options={(currencies ?? []).map((c) => ({ value: c.code, label: c.code }))} />}
          {currency !== 'GBP' && <TextField label={`Rate (GBP per 1 ${currency})`} type="number" step="0.0001" value={rate} onChange={setRate} hint="Demo rate; edit if you know the actual rate." />}
        </div>

        <div className="mt-6 overflow-x-auto">
          <table className="tbl min-w-[1100px]">
            <thead>
              <tr>
                <th className="w-44">Item</th><th className="min-w-[220px]">Description</th><th className="w-20 text-right">Qty</th><th className="w-28 text-right">Price</th>
                <th className="w-20 text-right">Disc %</th><th className="w-48">Account</th>{amountsAre !== 'NOTAX' && <th className="w-44">VAT</th>}
                {mode === 'PRO' && <th className="w-36">Project</th>}<th className="w-28 text-right">Amount</th><th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id}>
                  <td><select className="input py-1.5" aria-label={`Line ${i + 1} item`} value={l.itemId ?? ''} onChange={(e) => pickItem(i, e.target.value)}>
                    <option value="">-</option>{(items ?? []).filter((it) => !it.archived && (sales ? it.sells : it.buys)).sort((a, b) => a.code.localeCompare(b.code)).map((it) => <option key={it.id} value={it.id}>{it.code} · {it.name}</option>)}
                  </select></td>
                  <td><input className="input py-1.5" aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => update(i, { description: e.target.value })} /></td>
                  <td><input className="input py-1.5 text-right" aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={String(l.qty)} onChange={(e) => update(i, { qty: e.target.value as unknown as number })} /></td>
                  <td><MoneyInput className="input py-1.5" ariaLabel={`Line ${i + 1} unit price`} value={l.unitPrice} onChange={(p) => update(i, { unitPrice: p ?? 0 })} /></td>
                  <td><input className="input py-1.5 text-right" aria-label={`Line ${i + 1} discount`} inputMode="decimal" value={l.discountBp ? l.discountBp / 100 : ''} onChange={(e) => update(i, { discountBp: e.target.value ? Math.round(Number(e.target.value) * 100) : undefined })} /></td>
                  <td><AccountSelect className="input py-1.5" ariaLabel={`Line ${i + 1} account`} value={l.accountId} onChange={(v) => update(i, { accountId: v })} filter={(a) => (sales ? a.type === 'REVENUE' : a.type === 'EXPENSE' || a.subtype === 'FIXED_ASSET' || a.subtype === 'INVENTORY' || a.subtype === 'CURRENT_ASSET')} /></td>
                  {amountsAre !== 'NOTAX' && <td><TaxSelect className="input py-1.5" ariaLabel={`Line ${i + 1} VAT`} kind={sales ? 'SALES' : 'PURCHASE'} date={date} value={l.taxCode} onChange={(v) => update(i, { taxCode: v })} /></td>}
                  {mode === 'PRO' && <td><select className="input py-1.5" aria-label={`Line ${i + 1} project`} value={l.projectId ?? ''} onChange={(e) => update(i, { projectId: e.target.value || undefined })}><option value="">-</option>{(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>}
                  <td className="num pt-4">{calc && !('error' in calc) ? fmtMoney(calc.calcs[i]?.amount ?? 0, currency) : ''}</td>
                  <td><button type="button" className="btn-ghost p-1.5" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Icon name="trash" className="h-4 w-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="btn-ghost mt-2" onClick={() => setLines((ls) => [...ls, blankLine(kind, ls[ls.length - 1]?.taxCode, ls[ls.length - 1]?.accountId)])}><Icon name="plus" className="h-4 w-4" />Add line</button>

        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            <Field label="Notes (shown on the document)"><textarea className="input h-20" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            <Field label="Attachments">
              <div className="space-y-1 text-sm">
                {(files ?? []).filter(Boolean).map((f) => <div key={f!.id} className="flex items-center justify-between rounded-lg bg-ink-50 px-3 py-1.5 dark:bg-ink-800"><a href={f!.dataUrl} download={f!.name} className="link">{f!.name}</a><button className="btn-ghost p-1" aria-label={`Remove ${f!.name}`} onClick={() => setAttachments((a) => a.filter((x) => x !== f!.id))}><Icon name="x" className="h-4 w-4" /></button></div>)}
                <label className="btn-secondary cursor-pointer"><Icon name="upload" className="h-4 w-4" />Attach file<input type="file" className="sr-only" onChange={(e) => {
                  const f = e.target.files?.[0]; if (!f) return;
                  if (f.size > 2_000_000) { setError('Attachments must be under 2 MB in this demo'); return; }
                  const r = new FileReader();
                  r.onload = async () => { const fid = uid('f_'); await db.files.add({ id: fid, name: f.name, type: f.type, size: f.size, dataUrl: String(r.result), createdAt: new Date().toISOString() }); setAttachments((a) => [...a, fid]); };
                  r.readAsDataURL(f);
                }} /></label>
              </div>
            </Field>
          </div>
          <div className="rounded-xl bg-ink-50 p-4 dark:bg-ink-800/50">
            {calc && 'error' in calc ? <ErrorBox error={calc.error} /> : calc && (
              <dl className="space-y-1.5 text-sm">
                <div className="flex justify-between"><dt>Subtotal{amountsAre === 'INCLUSIVE' ? ' (net)' : ''}</dt><dd className="tabular-nums">{fmtMoney(calc.net, currency)}</dd></div>
                {[...vatByCode.entries()].map(([code, v]) => <div key={code} className="flex justify-between text-ink-500"><dt>VAT {code}</dt><dd className="tabular-nums">{fmtMoney(v, currency)}</dd></div>)}
                <div className="flex justify-between border-t border-ink-200 pt-2 text-lg font-bold dark:border-ink-700"><dt>Total</dt><dd className="tabular-nums">{fmtMoney(calc.total, currency)}</dd></div>
                {currency !== 'GBP' && <div className="flex justify-between text-xs text-ink-500"><dt>In GBP at {rate}</dt><dd>{fmtMoney(Math.round(calc.total * Number(rate)))}</dd></div>}
              </dl>
            )}
          </div>
        </div>
        <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
          <button className="btn-ghost" onClick={() => nav(-1)}>Cancel</button>
          {posted ? <button className="btn-primary" disabled={busy} onClick={() => save(false)}>Save and re-post</button> : <>
            <button className="btn-secondary" disabled={busy} onClick={() => save(false)}>Save draft</button>
            <button className="btn-primary" disabled={busy} onClick={() => save(true)}>{approveLabel}</button>
          </>}
        </div>
      </div>
      {newContact && <ContactModal contact={{ isCustomer: sales, isSupplier: !sales, currency: 'GBP' }} onClose={() => setNewContact(false)} onSaved={(c) => setContactId(c.id)} />}
    </div>
  );
}
