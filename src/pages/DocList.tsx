import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import type { Doc, DocKind } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { toInput } from '../lib/money';
import { toCsv } from '../services/bank';
import { KIND_LABEL } from '../services/docs';
import { useApp } from '../state/app';
import { dueOf, useContacts, useOutstanding } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { Badge, DataTable, Empty, Money, PageHeader, Tabs, downloadText } from '../ui/kit';
import NotFound from './NotFound';

export const KINDS: DocKind[] = ['INV', 'BILL', 'QUOTE', 'SCN', 'PCN', 'PO'];
const PLURAL: Record<DocKind, string> = { INV: 'Invoices', BILL: 'Bills', QUOTE: 'Quotes', SCN: 'Credit notes', PCN: 'Supplier credits', PO: 'Purchase orders' };
const TABS: Record<DocKind, string[]> = {
  INV: ['all', 'DRAFT', 'APPROVED', 'overdue', 'PAID', 'VOIDED'],
  BILL: ['all', 'DRAFT', 'APPROVED', 'overdue', 'PAID', 'VOIDED'],
  SCN: ['all', 'DRAFT', 'APPROVED', 'PAID', 'VOIDED'],
  PCN: ['all', 'DRAFT', 'APPROVED', 'PAID', 'VOIDED'],
  QUOTE: ['all', 'DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'INVOICED'],
  PO: ['all', 'DRAFT', 'APPROVED', 'BILLED', 'VOIDED'],
};
const TAB_LABEL: Record<string, string> = { all: 'All', DRAFT: 'Draft', APPROVED: 'Awaiting payment', overdue: 'Overdue', PAID: 'Paid', VOIDED: 'Voided', SENT: 'Sent', ACCEPTED: 'Accepted', DECLINED: 'Declined', INVOICED: 'Invoiced', BILLED: 'Billed' };

export const kindPerm = (k: DocKind) => (k === 'INV' || k === 'QUOTE' || k === 'SCN' ? 'sales' : 'purchases') as 'sales' | 'purchases';

export default function DocList() {
  const { kind: k } = useParams();
  const kind = k as DocKind;
  const [params, setParams] = useSearchParams();
  const docs = useLiveQuery(() => (KINDS.includes(kind) ? db.docs.where('kind').equals(kind).toArray() : Promise.resolve([] as Doc[])), [kind]);
  const out = useOutstanding();
  const contacts = useContacts();
  const nav = useNavigate();
  const { can } = useApp();
  const t = today();
  const tab = params.get('tab') ?? 'all';
  const filtered = useMemo(() => docs?.filter((d) => {
    if (tab === 'all') return true;
    if (tab === 'overdue') return !!d.dueDate && d.dueDate < t && dueOf(d, out) > 0;
    if (tab === 'APPROVED' && (kind === 'SCN' || kind === 'PCN')) return d.status === 'APPROVED';
    return d.status === tab;
  }), [docs, tab, out, t, kind]);
  if (!KINDS.includes(kind)) return <NotFound />;
  const counts = (s: string) => docs?.filter((d) => (s === 'all' ? true : s === 'overdue' ? !!d.dueDate && d.dueDate < t && dueOf(d, out) > 0 : d.status === s)).length;
  const name = (id: string) => contacts?.byId.get(id)?.name ?? '';
  const totalDue = (filtered ?? []).reduce((a, d) => a + (out?.get(d.id)?.base ?? 0), 0);

  const exportCsv = () => {
    const rows = (filtered ?? []).map((d) => [d.number, name(d.contactId), d.date, d.dueDate ?? '', d.reference ?? '', d.currency, toInput(d.net), toInput(d.vat), toInput(d.total), toInput(dueOf(d, out)), d.status]);
    downloadText(`${PLURAL[kind].toLowerCase().replace(/ /g, '-')}.csv`, toCsv(['Number', 'Contact', 'Date', 'Due', 'Reference', 'Currency', 'Net', 'VAT', 'Total', 'Due amount', 'Status'], rows));
  };

  return (
    <div>
      <PageHeader title={PLURAL[kind]} subtitle={kind === 'INV' || kind === 'BILL' ? <>Outstanding in this view: <Money p={totalDue} className="font-semibold" /></> : undefined}
        actions={<>
          <button className="btn-secondary" onClick={exportCsv}><Icon name="download" className="h-4 w-4" />CSV</button>
          {can(kindPerm(kind)) && <Link to={`/docs/${kind}/new`} className="btn-primary"><Icon name="plus" className="h-4 w-4" />New {KIND_LABEL[kind].toLowerCase()}</Link>}
        </>} />
      <Tabs value={tab} onChange={(v) => setParams(v === 'all' ? {} : { tab: v })} tabs={TABS[kind].map((s) => ({ value: s, label: TAB_LABEL[s] ?? s, count: counts(s) }))} />
      <div className="card">
        <DataTable rows={filtered} rowKey={(d) => d.id} onRowClick={(d) => nav(`/docs/${kind}/${d.id}`)}
          search={(d) => `${d.number} ${name(d.contactId)} ${d.reference ?? ''} ${(d.total / 100).toFixed(2)}`}
          initialSort={{ key: 'date', dir: -1 }}
          empty={<Empty icon={kind === 'BILL' ? 'bill' : 'invoice'} title={`No ${PLURAL[kind].toLowerCase()} here`} body={tab === 'all' ? `Create your first ${KIND_LABEL[kind].toLowerCase()}.` : 'Try another tab.'} action={can(kindPerm(kind)) && tab === 'all' ? <Link to={`/docs/${kind}/new`} className="btn-primary">New {KIND_LABEL[kind].toLowerCase()}</Link> : undefined} />}
          columns={[
            { key: 'number', header: 'Number', sort: (d) => d.number, render: (d) => <span className="font-medium">{d.number}</span> },
            { key: 'contact', header: 'Contact', sort: (d) => name(d.contactId), render: (d) => <div><div>{name(d.contactId)}</div>{d.reference && <div className="text-xs text-ink-500">{d.reference}</div>}</div> },
            { key: 'date', header: 'Date', sort: (d) => d.date, render: (d) => fmtDate(d.date), hideSm: true },
            { key: 'due', header: kind === 'QUOTE' ? 'Expires' : 'Due', sort: (d) => d.dueDate ?? d.expiryDate ?? '', hideSm: true, render: (d) => <span className={d.dueDate && d.dueDate < t && dueOf(d, out) > 0 ? 'font-semibold text-coral-600' : ''}>{fmtDate(d.dueDate ?? d.expiryDate)}</span> },
            { key: 'total', header: 'Total', align: 'right', sort: (d) => d.total * d.rate, render: (d) => <Money p={d.total} currency={d.currency} /> },
            ...(kind === 'INV' || kind === 'BILL' || kind === 'SCN' || kind === 'PCN' ? [{ key: 'owing', header: kind === 'SCN' || kind === 'PCN' ? 'Remaining' : 'Due', align: 'right' as const, sort: (d: Doc) => out?.get(d.id)?.base ?? 0, render: (d: Doc) => (dueOf(d, out) ? <Money p={dueOf(d, out)} currency={d.currency} /> : '') }] : []),
            { key: 'status', header: 'Status', render: (d) => <Badge status={d.dueDate && d.dueDate < t && dueOf(d, out) > 0 ? 'OVERDUE' : d.status} label={d.dueDate && d.dueDate < t && dueOf(d, out) > 0 ? 'Overdue' : undefined} /> },
          ]} />
      </div>
    </div>
  );
}
