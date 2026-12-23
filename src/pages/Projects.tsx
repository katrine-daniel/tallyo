import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import type { Project, TimeEntry } from '../db/types';
import { fmtDate, today } from '../lib/dates';
import { fmtMoney, type Pence } from '../lib/money';
import { invoiceProjectTime, logTime, saveProject, timeValue } from '../services/recurring';
import { useAction, useApp } from '../state/app';
import { useContacts } from '../state/hooks';
import { Icon } from '../ui/Icon';
import { Badge, ContactSelect, DataTable, Empty, Field, Modal, MoneyField, PageHeader, SelectField, Tabs, TextField } from '../ui/kit';

const hours = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

export default function Projects() {
  const { can, session } = useApp();
  const { run, busy } = useAction();
  const nav = useNavigate();
  const contacts = useContacts();
  const [tab, setTab] = useState<'projects' | 'time'>('projects');
  const [editP, setEditP] = useState<Partial<Project> | null>(null);
  const [editT, setEditT] = useState<Partial<TimeEntry> | null>(null);
  const data = useLiveQuery(async () => {
    const [projects, time, accounts] = await Promise.all([db.projects.toArray(), db.time.orderBy('date').reverse().toArray(), db.accounts.toArray()]);
    const accType = new Map(accounts.map((a) => [a.id, a.type]));
    const lines = await db.lines.where('projectId').anyOf(projects.map((p) => p.id)).toArray();
    const rows = projects.map((p) => {
      const te = time.filter((t) => t.projectId === p.id);
      const pl = lines.filter((l) => l.projectId === p.id);
      const income = pl.filter((l) => accType.get(l.accountId) === 'REVENUE').reduce((s, l) => s + l.credit - l.debit, 0);
      const costs = pl.filter((l) => accType.get(l.accountId) === 'EXPENSE').reduce((s, l) => s + l.debit - l.credit, 0);
      return {
        p, income, costs,
        minutes: te.reduce((s, t) => s + t.minutes, 0),
        unbilled: te.filter((t) => t.billable && !t.invoiceId).reduce((s, t) => s + timeValue(t), 0),
      };
    });
    return { rows, time, projects: new Map(projects.map((p) => [p.id, p])) };
  }, []);
  const editable = can('projects');
  return (
    <div>
      <PageHeader title="Projects & time" subtitle="Track time and costs against jobs, then invoice unbilled time."
        actions={editable && <>
          <button className="btn-secondary" onClick={() => setEditT({ date: today(), staff: session.userName, minutes: 60, billable: true, description: '' })}><Icon name="clock" className="h-4 w-4" />Log time</button>
          <button className="btn-primary" onClick={() => setEditP({ status: 'ACTIVE', budget: 0, hourlyRate: 7500, name: '' })}><Icon name="plus" className="h-4 w-4" />New project</button>
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'projects', label: 'Projects', count: data?.rows.length }, { value: 'time', label: 'Time entries', count: data?.time.length }]} />
      <div className="card">
        {tab === 'projects' ? (
          <DataTable rows={data?.rows} rowKey={(r) => r.p.id} onRowClick={editable ? (r) => setEditP(r.p) : undefined} search={(r) => r.p.name}
            empty={<Empty icon="briefcase" title="No projects" body="Create a project to track time, income and costs for a job." />}
            columns={[
              { key: 'n', header: 'Project', sort: (r) => r.p.name, render: (r) => <div><div className="font-medium">{r.p.name}</div><div className="text-xs text-ink-500">{r.p.contactId ? contacts?.byId.get(r.p.contactId)?.name : 'No customer'}{r.p.deadline ? ` · due ${fmtDate(r.p.deadline)}` : ''}</div></div> },
              { key: 's', header: 'Status', hideSm: true, render: (r) => <Badge status={r.p.status === 'ACTIVE' ? 'APPROVED' : 'PAID'} label={r.p.status === 'ACTIVE' ? 'Active' : 'Completed'} /> },
              { key: 't', header: 'Time', align: 'right', hideSm: true, sort: (r) => r.minutes, render: (r) => hours(r.minutes) },
              { key: 'i', header: 'Invoiced', align: 'right', sort: (r) => r.income, render: (r) => fmtMoney(r.income) },
              { key: 'c', header: 'Costs', align: 'right', hideSm: true, render: (r) => fmtMoney(r.costs) },
              { key: 'pr', header: 'Profit', align: 'right', render: (r) => <span className={r.income - r.costs < 0 ? 'text-coral-600' : ''}>{fmtMoney(r.income - r.costs)}{r.p.budget > 0 && <div className="text-xs text-ink-500">budget {fmtMoney(r.p.budget)}</div>}</span> },
              { key: 'u', header: 'Unbilled', align: 'right', render: (r) => r.unbilled > 0 && editable && can('sales') ? <button className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={async (e) => { e.stopPropagation(); const d = await run(() => invoiceProjectTime(r.p.id), 'Draft invoice created'); if (d) nav(`/docs/INV/${d.id}`); }}>Invoice {fmtMoney(r.unbilled)}</button> : fmtMoney(r.unbilled) },
            ]} />
        ) : (
          <DataTable rows={data?.time} rowKey={(t) => t.id} onRowClick={editable ? (t) => (t.invoiceId ? nav(`/docs/INV/${t.invoiceId}`) : setEditT(t)) : undefined} search={(t) => `${t.description} ${t.staff} ${data?.projects.get(t.projectId)?.name}`}
            empty={<Empty icon="clock" title="No time logged" />}
            columns={[
              { key: 'd', header: 'Date', sort: (t) => t.date, render: (t) => fmtDate(t.date) },
              { key: 'p', header: 'Project', render: (t) => <div><div>{data?.projects.get(t.projectId)?.name}</div><div className="text-xs text-ink-500">{t.description}</div></div> },
              { key: 's', header: 'Staff', hideSm: true, render: (t) => t.staff },
              { key: 'm', header: 'Duration', align: 'right', sort: (t) => t.minutes, render: (t) => hours(t.minutes) },
              { key: 'v', header: 'Value', align: 'right', render: (t) => (t.billable ? fmtMoney(timeValue(t)) : <span className="text-ink-400">Non-billable</span>) },
              { key: 'st', header: '', render: (t) => (t.invoiceId ? <Badge status="INVOICED" label="Invoiced" /> : null) },
            ]} />
        )}
      </div>
      {editP && <ProjectModal p={editP} onClose={() => setEditP(null)} />}
      {editT && <TimeModal t={editT} onClose={() => setEditT(null)} />}
    </div>
  );
}

function ProjectModal({ p, onClose }: { p: Partial<Project>; onClose: () => void }) {
  const [f, setF] = useState(p);
  const { run, busy } = useAction();
  const up = (x: Partial<Project>) => setF((v) => ({ ...v, ...x }));
  return (
    <Modal title={p.id ? 'Edit project' : 'New project'} onClose={onClose}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => run(async () => { await saveProject({ name: f.name ?? '', contactId: f.contactId || undefined, status: f.status ?? 'ACTIVE', budget: f.budget ?? 0, hourlyRate: f.hourlyRate ?? 0, deadline: f.deadline || undefined, id: f.id }); onClose(); }, 'Project saved')}>Save</button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Project name" required value={f.name} onChange={(v) => up({ name: v })} className="sm:col-span-2" />
        <Field label="Customer" className="sm:col-span-2"><ContactSelect role="customer" value={f.contactId} onChange={(v) => up({ contactId: v })} /></Field>
        <MoneyField label="Budget" value={f.budget} onChange={(v) => up({ budget: v ?? 0 })} />
        <MoneyField label="Default hourly rate" value={f.hourlyRate} onChange={(v) => up({ hourlyRate: v ?? 0 })} />
        <TextField label="Deadline" type="date" value={f.deadline} onChange={(v) => up({ deadline: v })} />
        <SelectField label="Status" value={f.status} onChange={(v) => up({ status: v as Project['status'] })} options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'COMPLETED', label: 'Completed' }]} />
      </div>
    </Modal>
  );
}

function TimeModal({ t, onClose }: { t: Partial<TimeEntry>; onClose: () => void }) {
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const [f, setF] = useState(t);
  const [dur, setDur] = useState(t.minutes ? (t.minutes / 60).toString() : '1');
  const { run, busy } = useAction();
  const up = (x: Partial<TimeEntry>) => setF((v) => ({ ...v, ...x }));
  const active = (projects ?? []).filter((p) => p.status === 'ACTIVE' || p.id === f.projectId);
  const projectId = f.projectId ?? active[0]?.id;
  const rate: Pence = f.rate ?? projects?.find((p) => p.id === projectId)?.hourlyRate ?? 0;
  return (
    <Modal title={t.id ? 'Edit time entry' : 'Log time'} onClose={onClose}
      footer={<>
        {t.id && <button className="btn-ghost mr-auto text-coral-600" onClick={() => run(async () => { await db.time.delete(t.id!); onClose(); }, 'Time entry deleted')}>Delete</button>}
        <button className="btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={busy || !active.length} onClick={() => run(async () => {
          const minutes = Math.round(Number(dur.replace(',', '.')) * 60);
          await logTime({ id: f.id, projectId: projectId ?? '', staff: f.staff ?? '', date: f.date ?? today(), minutes, description: f.description ?? '', billable: f.billable ?? true, rate });
          onClose();
        }, 'Time saved')}>Save</button>
      </>}>
      {!active.length ? <Empty icon="briefcase" title="Create a project first" /> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Project" value={projectId} onChange={(v) => up({ projectId: v, rate: undefined })} options={active.map((p) => ({ value: p.id, label: p.name }))} className="sm:col-span-2" />
          <TextField label="Date" type="date" value={f.date} onChange={(v) => up({ date: v })} />
          <TextField label="Hours" inputMode="decimal" value={dur} onChange={setDur} hint="e.g. 1.5 for 1h 30m" />
          <TextField label="Staff member" value={f.staff} onChange={(v) => up({ staff: v })} />
          <MoneyField label="Hourly rate" value={rate} onChange={(v) => up({ rate: v ?? 0 })} />
          <TextField label="Description" value={f.description} onChange={(v) => up({ description: v })} className="sm:col-span-2" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.billable ?? true} onChange={(e) => up({ billable: e.target.checked })} />Billable</label>
        </div>
      )}
    </Modal>
  );
}
