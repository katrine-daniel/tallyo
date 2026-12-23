import { useLiveQuery } from 'dexie-react-hooks';
import { meta, type PlanId } from '../db/db';
import { audit } from '../ledger/audit';
import { demoBilling } from '../services/providers';
import { useAction, useApp } from '../state/app';
import { Icon } from '../ui/Icon';
import { DemoTag, Loading, PageHeader } from '../ui/kit';

export const PLANS: { id: PlanId; name: string; price: string; blurb: string; features: string[] }[] = [
  { id: 'STARTER', name: 'Starter', price: '£12', blurb: 'For sole traders getting going.', features: ['20 invoices a month', '5 bills a month', 'Bank reconciliation', 'VAT returns'] },
  { id: 'GROW', name: 'Grow', price: '£28', blurb: 'For small teams with regular trading.', features: ['Unlimited invoices and bills', 'Bank rules and recurring', 'Quotes and purchase orders', 'Up to 5 users'] },
  { id: 'PRO', name: 'Pro', price: '£45', blurb: 'Everything for growing businesses.', features: ['Multi-currency', 'Projects, time and budgets', 'Fixed assets and inventory', 'Payroll for up to 10 staff'] },
  { id: 'PRACTICE', name: 'Practice', price: '£0', blurb: 'For accountants and bookkeepers.', features: ['Practice view across clients', 'Unlimited client companies', 'Lock dates and year-end tools', 'Free for adviser use'] },
];

export default function Plans() {
  const { companyId, can, toast } = useApp();
  const company = useLiveQuery(() => meta.companies.get(companyId), [companyId]);
  const { run, busy } = useAction();
  if (!company) return <Loading />;
  return (
    <div>
      <PageHeader title={<span className="flex items-center gap-2">Plan & billing <DemoTag what="Demo billing" /></span>} subtitle="Plans are simulated. No card is taken and nothing is charged. Changing plan does not limit features in this demo." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => {
          const current = company.plan === p.id;
          return (
            <div key={p.id} className={`card flex flex-col p-5 ${current ? 'ring-2 ring-brand-500' : ''}`}>
              <div className="flex items-center justify-between"><h2 className="text-lg font-bold">{p.name}</h2>{current && <span className="rounded-full bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand-800 dark:bg-brand-900/50 dark:text-brand-200">Current</span>}</div>
              <p className="mt-1 text-sm text-ink-500">{p.blurb}</p>
              <p className="mt-4"><span className="text-3xl font-bold">{p.price}</span><span className="text-sm text-ink-500"> / month (example)</span></p>
              <ul className="mt-4 flex-1 space-y-2 text-sm">{p.features.map((f) => <li key={f} className="flex gap-2"><Icon name="check" className="h-4 w-4 shrink-0 text-brand-600" />{f}</li>)}</ul>
              <button className={current ? 'btn-secondary mt-5' : 'btn-primary mt-5'} disabled={current || busy || !can('billing')} title={!can('billing') ? 'Only the owner can change plan' : undefined}
                onClick={async () => {
                  const r = await run(async () => {
                    const res = await demoBilling.changePlan(p.id);
                    await meta.companies.update(companyId, { plan: p.id });
                    await audit('change', 'plan', companyId, `${company.plan} to ${p.id} (${res.reference})`);
                    return res;
                  });
                  if (r) toast(`Switched to ${p.name}. Demo reference ${r.reference}`);
                }}>{current ? 'Your plan' : `Switch to ${p.name}`}</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
