import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Doc, Journal } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney, toBase } from '../lib/money';
import { docPdf } from '../lib/pdf';
import { lineAmount } from '../ledger/vat';
import { approveDoc, convertPO, convertQuote, docBalances, duplicateDoc, KIND_LABEL, markSent, POSTABLE, setQuoteStatus, voidDoc } from '../services/docs';
import { allocateCredit, recordPayment, removeAllocation, voidPayment } from '../services/payments';
import { demoEmail } from '../services/providers';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { Badge, Card, DemoTag, Empty, Field, Loading, Modal, MoneyInput, PageHeader, SelectField, TextField } from '../ui/kit';
import { KINDS, kindPerm } from './DocList';
import NotFound from './NotFound';

export default function DocView() {
  const { kind, id } = useParams();
  const doc = useLiveQuery(() => db.docs.get(id!), [id]);
  const contact = useLiveQuery(() => (doc ? db.contacts.get(doc.contactId) : undefined), [doc?.contactId]);
  const balances = useLiveQuery(() => (doc ? docBalances(doc) : undefined), [doc]);
  const history = useLiveQuery(async () => {
    if (!doc) return [];
    const lines = await db.lines.where('docId').equals(doc.id).toArray();
    const jids = [...new Set(lines.map((l) => l.journalId))].filter((j) => j !== doc.journalId);
    const journals = (await db.journals.bulkGet(jids)).filter(Boolean) as Journal[];
    const reversed = new Set((await db.journals.where('reversesId').anyOf(jids).toArray()).map((j) => j.reversesId));
    const payments = await db.payments.where('journalId').anyOf(jids).toArray();
    return journals.map((j) => {
      const mine = lines.filter((l) => l.journalId === j.id);
      const amt = mine.reduce((a, l) => a + (l.fxAmount !== undefined ? Math.abs(l.fxAmount) * Math.sign(l.debit - l.credit) : l.debit - l.credit), 0);
      return { j, amount: Math.abs(amt), reversed: reversed.has(j.id), payment: payments.find((p) => p.journalId === j.id) };
    }).sort((a, b) => (a.j.date < b.j.date ? -1 : 1));
  }, [doc]);
  const files = useLiveQuery(() => db.files.bulkGet(doc?.attachmentIds ?? []), [doc?.attachmentIds]);
  const { settings, can } = useApp();
  const { run, busy } = useAction();
  const nav = useNavigate();
  const app = useApp();
  const [modal, setModal] = useState<'pay' | 'credit' | 'email' | null>(null);

  if (doc === undefined) return <Loading />;
  if (!doc || doc.kind !== kind || !KINDS.includes(doc.kind)) return <NotFound />;
  const editable = can(kindPerm(doc.kind));
  const postable = POSTABLE.includes(doc.kind);
  const isDraft = doc.status === 'DRAFT' || doc.status === 'SUBMITTED';
  const due = balances?.outstanding ?? 0;
  const t = today();
  const overdue = !!doc.dueDate && doc.dueDate < t && due > 0;

  const pdf = async (open: boolean) => {
    if (!settings) return;
    const p = await docPdf(doc, settings, contact, postable && !isDraft ? due : undefined);
    if (open) window.open(p.output('bloburl'), '_blank', 'noopener'); else p.save(`${doc.number}.pdf`);
  };

  return (
    <div>
      <PageHeader back={{ to: `/docs/${doc.kind}`, label: KIND_LABEL[doc.kind] + 's' }}
        title={<span className="flex flex-wrap items-center gap-3">{KIND_LABEL[doc.kind]} {doc.number} <Badge status={overdue ? 'OVERDUE' : doc.status} label={overdue ? 'Overdue' : undefined} /></span>}
        subtitle={<><Link to={`/contacts/${doc.contactId}`} className="link">{contact?.name}</Link>{doc.reference && ` · ${doc.reference}`}{doc.sentAt && ` · sent ${fmtDate(doc.sentAt.slice(0, 10))}`}</>}
        actions={<>
          {editable && isDraft && <button className="btn-primary" disabled={busy} onClick={() => run(() => approveDoc(doc.id), doc.kind === 'QUOTE' ? 'Quote marked as sent' : 'Approved and posted')}>{doc.kind === 'QUOTE' ? 'Mark as sent' : 'Approve'}</button>}
          {editable && postable && doc.status === 'APPROVED' && (doc.kind === 'INV' || doc.kind === 'BILL') && can('bank') && <button className="btn-primary" onClick={() => setModal('pay')}>Record payment</button>}
          {editable && (doc.kind === 'SCN' || doc.kind === 'PCN') && doc.status === 'APPROVED' && <><button className="btn-primary" onClick={() => setModal('credit')}>Apply credit</button>{can('bank') && <button className="btn-secondary" onClick={() => setModal('pay')}>Refund</button>}</>}
          {editable && doc.kind === 'QUOTE' && ['SENT', 'DRAFT', 'ACCEPTED'].includes(doc.status) && <button className="btn-primary" disabled={busy} onClick={() => run(async () => { const i = await convertQuote(doc.id); nav(`/docs/INV/${i.id}/edit`); }, 'Invoice created from quote')}>Convert to invoice</button>}
          {editable && doc.kind === 'QUOTE' && doc.status === 'SENT' && <><button className="btn-secondary" onClick={() => run(() => setQuoteStatus(doc.id, 'ACCEPTED'), 'Marked accepted')}>Accepted</button><button className="btn-secondary" onClick={() => run(() => setQuoteStatus(doc.id, 'DECLINED'), 'Marked declined')}>Declined</button></>}
          {can('purchases') && doc.kind === 'PO' && doc.status === 'APPROVED' && <button className="btn-primary" disabled={busy} onClick={() => run(async () => { const b = await convertPO(doc.id); nav(`/docs/BILL/${b.id}/edit`); }, 'Bill created from purchase order')}>Copy to bill</button>}
          <Menu items={[
            { label: 'Download PDF', icon: 'download', on: () => run(() => pdf(false)) },
            { label: 'Preview PDF', icon: 'eye', on: () => run(() => pdf(true)) },
            ...(doc.kind !== 'BILL' && doc.kind !== 'PCN' ? [{ label: 'Email (demo)', icon: 'mail', on: () => setModal('email') }] : []),
            ...(editable && doc.status !== 'VOIDED' && doc.status !== 'PAID' && doc.status !== 'INVOICED' && doc.status !== 'BILLED' && (isDraft || !postable || (balances?.paid ?? 0) === 0) ? [{ label: 'Edit', icon: 'file', on: () => nav(`/docs/${doc.kind}/${doc.id}/edit`) }] : []),
            ...(editable ? [{ label: 'Copy to new draft', icon: 'copy', on: () => run(async () => { const d = await duplicateDoc(doc.id); nav(`/docs/${d.kind}/${d.id}/edit`); }, 'Copied') }] : []),
            ...(editable && doc.status !== 'VOIDED' ? [{ label: isDraft ? 'Delete draft' : 'Void', icon: 'trash', danger: true, on: async () => {
              if (await app.confirm(isDraft ? 'Delete this draft?' : `Void ${doc.number}?`, { body: isDraft ? 'Drafts were never posted, so they are removed.' : 'A reversing journal is posted. The original entry stays in the ledger and audit log.', danger: true, confirm: isDraft ? 'Delete' : 'Void' })) {
                await run(async () => { await voidDoc(doc.id, 'voided by user'); if (isDraft) nav(`/docs/${doc.kind}`); }, isDraft ? 'Draft deleted' : 'Voided');
              }
            } }] : []),
          ]} />
        </>} />

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="card overflow-hidden lg:col-span-2">
          <div className="grid grid-cols-2 gap-4 border-b border-ink-100 p-5 text-sm dark:border-ink-800 sm:grid-cols-4">
            <div><div className="text-ink-500">Date</div><div className="font-medium">{fmtDate(doc.date)}</div></div>
            {doc.dueDate && <div><div className="text-ink-500">Due</div><div className={`font-medium ${overdue ? 'text-coral-600' : ''}`}>{fmtDate(doc.dueDate)}</div></div>}
            {doc.expiryDate && <div><div className="text-ink-500">Expires</div><div className="font-medium">{fmtDate(doc.expiryDate)}</div></div>}
            <div><div className="text-ink-500">Currency</div><div className="font-medium">{doc.currency}{doc.currency !== 'GBP' && ` @ ${doc.rate}`}</div></div>
            <div><div className="text-ink-500">Amounts</div><div className="font-medium">{doc.amountsAre === 'EXCLUSIVE' ? 'Tax exclusive' : doc.amountsAre === 'INCLUSIVE' ? 'Tax inclusive' : 'No tax'}</div></div>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Description</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="hidden sm:table-cell">VAT</th><th className="text-right">Amount</th></tr></thead>
              <tbody>{doc.lines.map((l) => <tr key={l.id}><td>{l.description}{l.discountBp ? <span className="text-xs text-ink-500"> (less {l.discountBp / 100}%)</span> : null}</td><td className="num">{l.qty}</td><td className="num">{fmtMoney(l.unitPrice, doc.currency)}</td><td className="hidden sm:table-cell">{l.taxCode}</td><td className="num">{fmtMoney(lineAmount(l), doc.currency)}</td></tr>)}</tbody>
            </table>
          </div>
          <dl className="ml-auto max-w-xs space-y-1 p-5 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{fmtMoney(doc.net, doc.currency)}</dd></div>
            <div className="flex justify-between"><dt>VAT</dt><dd className="tabular-nums">{fmtMoney(doc.vat, doc.currency)}</dd></div>
            <div className="flex justify-between border-t border-ink-200 pt-2 text-base font-bold dark:border-ink-700"><dt>Total</dt><dd className="tabular-nums">{fmtMoney(doc.total, doc.currency)}</dd></div>
            {postable && !isDraft && doc.status !== 'VOIDED' && <div className="flex justify-between text-base font-bold text-brand-700 dark:text-brand-300"><dt>{doc.kind === 'SCN' || doc.kind === 'PCN' ? 'Remaining credit' : 'Amount due'}</dt><dd className="tabular-nums" data-testid="amount-due">{balances ? fmtMoney(due, doc.currency) : '…'}</dd></div>}
          </dl>
          {doc.notes && <p className="border-t border-ink-100 px-5 py-3 text-sm text-ink-600 dark:border-ink-800 dark:text-ink-300">{doc.notes}</p>}
        </div>
        <div className="space-y-5">
          <Card title="Payments & credits" padded={false}>
            {!history || history.length === 0 ? <Empty icon="wallet" title={postable ? 'No payments yet' : 'Not a posting document'} /> : (
              <ul className="divide-y divide-ink-100 text-sm dark:divide-ink-800">
                {history.map(({ j, amount, reversed, payment }) => (
                  <li key={j.id} className={`px-4 py-2.5 ${reversed || j.reversesId ? 'text-ink-400 line-through' : ''}`}>
                    <div className="flex justify-between"><Link className="link" to={`/journals/${j.id}`}>{j.source === 'ALLOCATION' ? 'Credit applied' : j.source === 'REVERSAL' ? 'Reversal' : 'Payment'}</Link><span className="tabular-nums">{fmtMoney(amount, doc.currency)}</span></div>
                    <div className="flex justify-between text-xs text-ink-500"><span>{fmtDate(j.date)} · {j.number}</span>
                      {!reversed && !j.reversesId && editable && (payment ? <button className="link text-xs" onClick={async () => { if (await app.confirm('Remove this payment?', { body: 'A reversing journal is posted.', danger: true, confirm: 'Remove' })) run(() => voidPayment(payment.id), 'Payment removed'); }}>Remove</button>
                        : j.source === 'ALLOCATION' ? <button className="link text-xs" onClick={() => run(() => removeAllocation(j.id), 'Allocation removed')}>Remove</button> : null)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {doc.journalId && <Card title="Accounting"><Link className="link text-sm" to={`/journals/${doc.journalId}`}>View posted journal</Link>{doc.sourceId && <p className="mt-2 text-sm"><Link className="link" to={`/docs/${doc.kind === 'INV' ? 'QUOTE' : 'PO'}/${doc.sourceId}`}>View source document</Link></p>}</Card>}
          {files && files.filter(Boolean).length > 0 && <Card title="Attachments"><ul className="space-y-1 text-sm">{files.filter(Boolean).map((f) => <li key={f!.id}><a className="link" href={f!.dataUrl} download={f!.name}>{f!.name}</a></li>)}</ul></Card>}
        </div>
      </div>
      {modal === 'pay' && <PayModal doc={doc} due={due} onClose={() => setModal(null)} />}
      {modal === 'credit' && <CreditModal doc={doc} remaining={due} onClose={() => setModal(null)} />}
      {modal === 'email' && <EmailModal doc={doc} to={contact?.email ?? ''} onClose={() => setModal(null)} />}
    </div>
  );
}

function Menu({ items }: { items: { label: string; icon: string; on: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button className="btn-secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>More<Icon name="chevronDown" className="h-4 w-4" /></button>
      {open && (
        <div role="menu" className="card absolute right-0 z-30 mt-1 w-52 p-1.5" onMouseLeave={() => setOpen(false)}>
          {items.map((i) => <button key={i.label} role="menuitem" className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-100 dark:hover:bg-ink-800 ${i.danger ? 'text-coral-600' : ''}`} onClick={() => { setOpen(false); i.on(); }}><Icon name={i.icon} className="h-4 w-4" />{i.label}</button>)}
        </div>
      )}
    </div>
  );
}

function PayModal({ doc, due, onClose }: { doc: Doc; due: number; onClose: () => void }) {
  const banks = useLiveQuery(() => db.bankAccounts.toArray(), []);
  const [bank, setBank] = useState('');
  const [date, setDate] = useState(today() < doc.date ? doc.date : today());
  const [amount, setAmount] = useState<number | null>(due);
  const [bankAmount, setBankAmount] = useState<number | null>(doc.currency !== 'GBP' ? toBase(due, doc.rate) : null);
  const [reference, setReference] = useState('');
  const { run, busy } = useAction();
  const bankId = bank || banks?.[0]?.id || '';
  return (
    <Modal title={`${doc.kind === 'SCN' || doc.kind === 'PCN' ? 'Refund' : 'Record payment for'} ${doc.number}`} onClose={onClose} footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy || !amount} onClick={() => run(async () => {
        await recordPayment({ date, bankAccountId: bankId, allocations: [{ docId: doc.id, amount: amount ?? 0 }], bankAmount: doc.currency !== 'GBP' ? bankAmount ?? undefined : undefined, reference: reference || undefined });
        onClose();
      }, 'Payment recorded')}>Record payment</button>
    </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`Amount (${doc.currency})`} hint={`Outstanding ${fmtMoney(due, doc.currency)}. Enter less for a part payment.`}><MoneyInput ariaLabel="Payment amount" value={amount} onChange={setAmount} /></Field>
        <TextField label="Date paid" type="date" value={date} onChange={setDate} />
        <SelectField label="Paid to/from" value={bankId} onChange={setBank} options={(banks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
        <TextField label="Reference" value={reference} onChange={setReference} />
        {doc.currency !== 'GBP' && <Field label="Amount in GBP that reached the bank" hint="Any difference from the invoice rate is booked as a realised exchange gain or loss."><MoneyInput ariaLabel="Bank amount in GBP" value={bankAmount} onChange={setBankAmount} /></Field>}
      </div>
    </Modal>
  );
}

function CreditModal({ doc, remaining, onClose }: { doc: Doc; remaining: number; onClose: () => void }) {
  const targetKind = doc.kind === 'SCN' ? 'INV' : 'BILL';
  const targets = useLiveQuery(async () => {
    const list = await db.docs.where('contactId').equals(doc.contactId).filter((d) => d.kind === targetKind && d.status === 'APPROVED' && d.currency === doc.currency).toArray();
    return Promise.all(list.map(async (d) => ({ d, due: (await docBalances(d)).outstanding })));
  }, [doc.id]);
  const [alloc, setAlloc] = useState<Record<string, number | null>>({});
  const { run, busy } = useAction();
  const total = Object.values(alloc).reduce<number>((a, v) => a + (v ?? 0), 0);
  return (
    <Modal title={`Apply ${doc.number}`} onClose={onClose} footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy || total <= 0 || total > remaining} onClick={() => run(async () => {
        for (const [id, amt] of Object.entries(alloc)) if (amt) await allocateCredit(doc.id, id, amt, today() < doc.date ? doc.date : today());
        onClose();
      }, 'Credit applied')}>Apply {fmtMoney(total, doc.currency)}</button>
    </>}>
      <p className="mb-3 text-sm text-ink-500">Remaining credit: <b>{fmtMoney(remaining, doc.currency)}</b></p>
      {!targets ? <Loading /> : targets.length === 0 ? <Empty title={`No open ${targetKind === 'INV' ? 'invoices' : 'bills'} for this contact`} /> : (
        <table className="tbl"><thead><tr><th>Document</th><th className="text-right">Due</th><th className="w-36 text-right">Apply</th></tr></thead>
          <tbody>{targets.map(({ d, due }) => <tr key={d.id}><td>{d.number}<div className="text-xs text-ink-500">{fmtDate(d.date)}</div></td><td className="num">{fmtMoney(due, d.currency)}</td><td><MoneyInput ariaLabel={`Apply to ${d.number}`} value={alloc[d.id] ?? null} onChange={(p) => setAlloc({ ...alloc, [d.id]: p })} /></td></tr>)}</tbody>
        </table>
      )}
    </Modal>
  );
}

function EmailModal({ doc, to, onClose }: { doc: Doc; to: string; onClose: () => void }) {
  const { settings } = useApp();
  const [addr, setAddr] = useState(to);
  const [subject, setSubject] = useState(`${KIND_LABEL[doc.kind]} ${doc.number} from ${settings?.name}`);
  const [body, setBody] = useState(`Hello,\n\nPlease find ${KIND_LABEL[doc.kind].toLowerCase()} ${doc.number} for ${fmtMoney(doc.total, doc.currency)} attached.\n\nKind regards,\n${settings?.name}`);
  const { run, busy } = useAction();
  return (
    <Modal title="Email document" onClose={onClose} footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) throw new Error('Enter a valid email address');
        await demoEmail.send(addr, subject, body);
        await markSent(doc.id);
        onClose();
      }, 'Marked as sent (demo: no email left this browser)')}>Send (demo)</button>
    </>}>
      <p className="mb-3 flex items-center gap-2 text-sm text-ink-500"><DemoTag /> No email is actually sent. The document is marked as sent.</p>
      <div className="space-y-3">
        <TextField label="To" type="email" value={addr} onChange={setAddr} />
        <TextField label="Subject" value={subject} onChange={setSubject} />
        <Field label="Message"><textarea className="input h-36" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
