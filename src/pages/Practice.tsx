import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { TallyoDB, meta } from '../db/db';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney } from '../lib/money';
import { useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { DataTable, Empty, PageHeader } from '../ui/kit';
import { PLANS } from './Plans';

interface ClientRow { id: string; name: string; plan: string; isDemo: boolean; cash: number; ar: number; ap: number; overdue: number; unreconciled: number; lockDate?: string; vatLock?: string; error?: string }

/** Read-only summary of one company database, opened side by side with the active one. */
async function summarise(id: string): Promise<Omit<ClientRow, 'name' | 'plan' | 'isDemo'>> {
  const d = new TallyoDB(id);
  try {
    await d.open();
    const [s, accounts, banks] = await Promise.all([d.settings.get('company'), d.accounts.toArray(), d.bankAccounts.toArray()]);
    const ar = accounts.find((a) => a.system === 'AR');
    const ap = accounts.find((a) => a.system === 'AP');
    const ids = [...banks.map((b) => b.id), ar?.id, ap?.id].filter(Boolean) as string[];
    const lines = await d.lines.where('accountId').anyOf(ids).toArray();
    const sum = (accId?: string) => lines.filter((l) => l.accountId === accId).reduce((x, l) => x + l.debit - l.credit, 0);
    const t = today();
    const docs = await d.docs.where('kind').equals('INV').toArray();
    const arLines = lines.filter((l) => l.accountId === ar?.id && l.docId);
    const outByDoc = new Map<string, number>();
    for (const l of arLines) outByDoc.set(l.docId!, (outByDoc.get(l.docId!) ?? 0) + l.debit - l.credit);
    const overdue = docs.filter((doc) => doc.dueDate && doc.dueDate < t && (outByDoc.get(doc.id) ?? 0) > 0).length;
    return {
      id, cash: banks.reduce((x, b) => x + sum(b.id), 0), ar: sum(ar?.id), ap: -sum(ap?.id), overdue,
      unreconciled: await d.statementLines.where('reconciled').equals(0).count(), lockDate: s?.lockDate, vatLock: s?.vatLockDate,
    };
  } catch (e) {
    return { id, cash: 0, ar: 0, ap: 0, overdue: 0, unreconciled: 0, error: (e as Error).message };
  } finally {
    d.close();
  }
}

export default function Practice() {
  const { switchCompany, companyId } = useApp();
  const nav = useNavigate();
  const rows = useLiveQuery(async () => {
    const companies = await meta.companies.toArray();
    return Promise.all(companies.map(async (c): Promise<ClientRow> => ({ ...(await summarise(c.id)), name: c.name, plan: PLANS.find((p) => p.id === c.plan)?.name ?? c.plan, isDemo: c.isDemo })));
  }, []);
  return (
    <div>
      <PageHeader title="Practice view" subtitle="All companies in this browser at a glance, for accountants and bookkeepers managing several clients."
        actions={<button className="btn-primary" onClick={() => nav('/plans')}><Icon name="grid" className="h-4 w-4" />Plans</button>} />
      <div className="card">
        <DataTable rows={rows} rowKey={(r) => r.id} search={(r) => r.name}
          onRowClick={(r) => { if (r.id !== companyId) switchCompany(r.id); nav('/dashboard'); }}
          empty={<Empty icon="grid" title="No companies" />}
          columns={[
            { key: 'n', header: 'Company', sort: (r) => r.name, render: (r) => <div><div className="font-medium">{r.name}{r.id === companyId && <span className="ml-2 text-xs text-brand-700">(open)</span>}</div><div className="text-xs text-ink-500">{r.plan}{r.isDemo ? ' · demo data' : ''}{r.error ? ` · ${r.error}` : ''}</div></div> },
            { key: 'c', header: 'Cash', align: 'right', sort: (r) => r.cash, render: (r) => fmtMoney(r.cash) },
            { key: 'ar', header: 'Owed to them', align: 'right', hideSm: true, render: (r) => <span>{fmtMoney(r.ar)}{r.overdue > 0 && <div className="text-xs text-coral-600">{r.overdue} overdue</div>}</span> },
            { key: 'ap', header: 'They owe', align: 'right', hideSm: true, render: (r) => fmtMoney(r.ap) },
            { key: 'u', header: 'To reconcile', align: 'right', sort: (r) => r.unreconciled, render: (r) => r.unreconciled },
            { key: 'l', header: 'Locked to', hideSm: true, render: (r) => (r.lockDate ? fmtDate(r.lockDate) : '–') },
            { key: 'v', header: 'VAT filed to', hideSm: true, render: (r) => (r.vatLock ? fmtDate(r.vatLock) : '–') },
          ]} />
      </div>
    </div>
  );
}
