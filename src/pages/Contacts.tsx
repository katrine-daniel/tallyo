import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Contact } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { saveContact } from '../services/accounting';
import { KIND_LABEL } from '../services/docs';
import { useAction, useApp } from '../state/app';
import { dueOf, useOutstanding } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { AccountField, Badge, Card, DataTable, Empty, Loading, Modal, Money, PageHeader, SelectField, Tabs, TextField } from '../ui/kit';

type Tab = 'all' | 'customers' | 'suppliers' | 'archived';

export default function Contacts() {
  const contacts = useLiveQuery(() => db.contacts.orderBy('name').toArray(), []);
  const out = useOutstanding();
  const docs = useLiveQuery(() => db.docs.toArray(), []);
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('all');
  const [edit, setEdit] = useState<Partial<Contact> | null>(params.get('new') ? { isCustomer: true, currency: 'GBP' } : null);
  const nav = useNavigate();
  const { can } = useApp();
  const balances = useMemo(() => {
    const m = new Map<string, { owed: number; owing: number }>();
    for (const d of docs ?? []) {
      const due = out?.get(d.id)?.base ?? 0;
      if (!due || d.status === 'VOIDED') continue;
      const b = m.get(d.contactId) ?? { owed: 0, owing: 0 };
      if (d.kind === 'INV') b.owed += due; else if (d.kind === 'SCN') b.owed -= due; else if (d.kind === 'BILL') b.owing += due; else if (d.kind === 'PCN') b.owing -= due;
      m.set(d.contactId, b);
    }
    return m;
  }, [docs, out]);
  const rows = contacts?.filter((c) => (tab === 'archived' ? c.archived : !c.archived) && (tab !== 'customers' || c.isCustomer) && (tab !== 'suppliers' || c.isSupplier));
  return (
    <div>
      <PageHeader title="Contacts" subtitle="Customers and suppliers" actions={can('contacts') && <button className="btn-primary" onClick={() => setEdit({ isCustomer: true, currency: 'GBP' })}><Icon name="plus" className="h-4 w-4" />New contact</button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'all', label: 'All' }, { value: 'customers', label: 'Customers' }, { value: 'suppliers', label: 'Suppliers' }, { value: 'archived', label: 'Archived' }]} />
      <div className="card">
        <DataTable rows={rows} rowKey={(c) => c.id} onRowClick={(c) => nav(`/contacts/${c.id}`)} search={(c) => `${c.name} ${c.email ?? ''} ${c.contactPerson ?? ''}`}
          initialSort={{ key: 'name', dir: 1 }}
          empty={<Empty icon="users" title="No contacts yet" body="Add customers and suppliers, or import them from CSV in setup." />}
          columns={[
            { key: 'name', header: 'Name', sort: (c) => c.name.toLowerCase(), render: (c) => <div><div className="font-medium">{c.name}</div><div className="text-xs text-ink-500">{[c.isCustomer && 'Customer', c.isSupplier && 'Supplier'].filter(Boolean).join(' & ')}{c.currency !== 'GBP' && ` · ${c.currency}`}</div></div> },
            { key: 'email', header: 'Email', hideSm: true, render: (c) => c.email ?? '' },
            { key: 'owed', header: 'They owe you', align: 'right', sort: (c) => balances.get(c.id)?.owed ?? 0, render: (c) => balances.get(c.id)?.owed ? <Money p={balances.get(c.id)!.owed} /> : '' },
            { key: 'owing', header: 'You owe them', align: 'right', sort: (c) => balances.get(c.id)?.owing ?? 0, render: (c) => balances.get(c.id)?.owing ? <Money p={balances.get(c.id)!.owing} /> : '' },
          ]} />
      </div>
      {edit && <ContactModal contact={edit} onClose={() => { setEdit(null); if (params.get('new')) setParams({}); }} />}
    </div>
  );
}

export function ContactModal({ contact, onClose, onSaved }: { contact: Partial<Contact>; onClose: () => void; onSaved?: (c: Contact) => void }) {
  const [c, setC] = useState<Partial<Contact>>(contact);
  const { run, busy } = useAction();
  const currencies = useLiveQuery(() => db.currencies.toArray(), []);
  const set = <K extends keyof Contact>(k: K, v: Contact[K]) => setC((x) => ({ ...x, [k]: v }));
  return (
    <Modal title={contact.id ? 'Edit contact' : 'New contact'} onClose={onClose} wide footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
        if (!c.isCustomer && !c.isSupplier) throw new Error('Tick customer, supplier or both');
        const saved = await saveContact({ ...(c as Contact), name: c.name ?? '', currency: c.currency ?? 'GBP', isCustomer: !!c.isCustomer, isSupplier: !!c.isSupplier });
        onSaved?.(saved);
        onClose();
      }, 'Contact saved')}>Save contact</button>
    </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Name" required autoFocus value={c.name} onChange={(v) => set('name', v)} className="sm:col-span-2" />
        <div className="flex gap-6 sm:col-span-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!c.isCustomer} onChange={(e) => set('isCustomer', e.target.checked)} />Customer</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!c.isSupplier} onChange={(e) => set('isSupplier', e.target.checked)} />Supplier</label>
        </div>
        <TextField label="Contact person" value={c.contactPerson} onChange={(v) => set('contactPerson', v)} />
        <TextField label="Email" type="email" value={c.email} onChange={(v) => set('email', v || undefined)} />
        <TextField label="Phone" value={c.phone} onChange={(v) => set('phone', v)} />
        <TextField label="VAT number" value={c.vatNumber} onChange={(v) => set('vatNumber', v)} />
        <TextField label="Address" value={c.address?.line1} onChange={(v) => set('address', { ...c.address, line1: v })} />
        <TextField label="Town or city" value={c.address?.city} onChange={(v) => set('address', { ...c.address, city: v })} />
        <TextField label="Postcode" value={c.address?.postcode} onChange={(v) => set('address', { ...c.address, postcode: v })} />
        <TextField label="Country" value={c.address?.country} onChange={(v) => set('address', { ...c.address, country: v })} />
        <SelectField label="Currency" value={c.currency ?? 'GBP'} onChange={(v) => set('currency', v)} options={(currencies ?? [{ code: 'GBP', name: 'Pound sterling' }]).map((x) => ({ value: x.code, label: `${x.code} - ${x.name}` }))} />
        <TextField label="Payment terms (days)" type="number" min={0} value={c.paymentTermsDays} onChange={(v) => set('paymentTermsDays', v === '' ? undefined : Number(v))} hint="Blank uses the company default" />
        <AccountField label="Default account" value={c.defaultAccountId} onChange={(v) => set('defaultAccountId', v || undefined)} filter={(a) => a.type === 'REVENUE' || a.type === 'EXPENSE' || a.subtype === 'FIXED_ASSET'} />
        <TextField label="Notes" value={c.notes} onChange={(v) => set('notes', v)} />
        {c.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!c.archived} onChange={(e) => set('archived', e.target.checked)} />Archived</label>}
      </div>
    </Modal>
  );
}

export function ContactDetail() {
  const { id } = useParams();
  const contact = useLiveQuery(() => db.contacts.get(id!), [id]);
  const docs = useLiveQuery(() => db.docs.where('contactId').equals(id!).toArray(), [id]);
  const out = useOutstanding();
  const [edit, setEdit] = useState(false);
  const nav = useNavigate();
  const { can } = useApp();
  if (contact === undefined) return <Loading />;
  if (!contact) return <Empty title="Contact not found" action={<Link to="/contacts" className="btn-secondary">Back to contacts</Link>} />;
  const t = today();
  const owed = (docs ?? []).filter((d) => d.kind === 'INV').reduce((a, d) => a + dueOf(d, out), 0);
  const owing = (docs ?? []).filter((d) => d.kind === 'BILL').reduce((a, d) => a + dueOf(d, out), 0);
  const overdue = (docs ?? []).filter((d) => (d.kind === 'INV' || d.kind === 'BILL') && d.dueDate && d.dueDate < t && dueOf(d, out) > 0).reduce((a, d) => a + dueOf(d, out), 0);
  return (
    <div>
      <PageHeader title={contact.name} back={{ to: '/contacts', label: 'Contacts' }} subtitle={[contact.isCustomer && 'Customer', contact.isSupplier && 'Supplier', contact.currency !== 'GBP' && contact.currency].filter(Boolean).join(' · ')}
        actions={<>
          {can('contacts') && <button className="btn-secondary" onClick={() => setEdit(true)}>Edit</button>}
          {contact.isCustomer && can('sales') && <Link className="btn-primary" to={`/docs/INV/new?contact=${contact.id}`}>New invoice</Link>}
          {contact.isSupplier && can('purchases') && <Link className="btn-primary" to={`/docs/BILL/new?contact=${contact.id}`}>New bill</Link>}
        </>} />
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Details">
          <dl className="space-y-2 text-sm">
            {contact.contactPerson && <div><dt className="text-ink-500">Contact</dt><dd>{contact.contactPerson}</dd></div>}
            {contact.email && <div><dt className="text-ink-500">Email</dt><dd>{contact.email}</dd></div>}
            {contact.phone && <div><dt className="text-ink-500">Phone</dt><dd>{contact.phone}</dd></div>}
            {contact.address?.line1 && <div><dt className="text-ink-500">Address</dt><dd>{[contact.address.line1, contact.address.city, contact.address.postcode, contact.address.country].filter(Boolean).join(', ')}</dd></div>}
            {contact.vatNumber && <div><dt className="text-ink-500">VAT number</dt><dd>{contact.vatNumber}</dd></div>}
            <div><dt className="text-ink-500">Payment terms</dt><dd>{contact.paymentTermsDays ?? 'Company default'} days</dd></div>
          </dl>
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-ink-100 pt-4 text-center dark:border-ink-800">
            <div><div className="text-xs text-ink-500">Owes you</div><Money p={owed} currency={contact.currency} className="font-semibold" /></div>
            <div><div className="text-xs text-ink-500">You owe</div><Money p={owing} currency={contact.currency} className="font-semibold" /></div>
            <div><div className="text-xs text-ink-500">Overdue</div><Money p={overdue} currency={contact.currency} className={overdue ? 'font-semibold text-coral-600' : 'font-semibold'} /></div>
          </div>
        </Card>
        <Card title="Activity" className="lg:col-span-2" padded={false}>
          <DataTable rows={docs?.sort((a, b) => (a.date < b.date ? 1 : -1))} rowKey={(d) => d.id} onRowClick={(d) => nav(`/docs/${d.kind}/${d.id}`)}
            empty={<Empty icon="invoice" title="No transactions with this contact" />}
            columns={[
              { key: 'date', header: 'Date', sort: (d) => d.date, render: (d) => fmtDate(d.date) },
              { key: 'type', header: 'Type', render: (d) => KIND_LABEL[d.kind] },
              { key: 'num', header: 'Number', render: (d) => d.number },
              { key: 'status', header: 'Status', render: (d) => <Badge status={d.status} /> },
              { key: 'total', header: 'Total', align: 'right', sort: (d) => d.total, render: (d) => <Money p={d.total} currency={d.currency} /> },
              { key: 'due', header: 'Due', align: 'right', render: (d) => dueOf(d, out) ? <Money p={dueOf(d, out)} currency={d.currency} /> : '' },
            ]} />
        </Card>
      </div>
      {edit && <ContactModal contact={contact} onClose={() => setEdit(false)} />}
    </div>
  );
}
