import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import { toCsv } from '../services/bank';
import { Icon } from '../ui/Icon';
import { DataTable, Empty, PageHeader, SelectField, downloadText } from '../ui/kit';

export default function Audit() {
  const entries = useLiveQuery(() => db.audit.orderBy('at').reverse().toArray(), []);
  const [entity, setEntity] = useState('');
  const entities = [...new Set((entries ?? []).map((e) => e.entity))].sort();
  const rows = entries?.filter((e) => !entity || e.entity === entity);
  const fmt = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div>
      <PageHeader title="Audit log" subtitle="Every change, who made it and when. Entries cannot be edited or deleted from the app."
        actions={rows && rows.length > 0 && <button className="btn-secondary" onClick={() => downloadText('audit-log.csv', toCsv(['When', 'User', 'Role', 'Action', 'Record', 'Details'], rows.map((e) => [e.at, e.user, e.role, e.action, e.entity, e.details ?? ''])))}><Icon name="download" className="h-4 w-4" />CSV</button>} />
      <div className="mb-3 max-w-xs"><SelectField label="Record type" value={entity} onChange={setEntity} options={[{ value: '', label: 'All records' }, ...entities.map((e) => ({ value: e, label: e }))]} /></div>
      <div className="card">
        <DataTable rows={rows} rowKey={(e) => e.id} search={(e) => `${e.user} ${e.action} ${e.entity} ${e.details ?? ''}`} pageSize={100}
          empty={<Empty icon="shield" title="No audit entries" />}
          columns={[
            { key: 'at', header: 'When', sort: (e) => e.at, render: (e) => <span className="whitespace-nowrap">{fmt(e.at)}</span> },
            { key: 'u', header: 'User', hideSm: true, render: (e) => <div>{e.user}<div className="text-xs text-ink-500">{e.role}</div></div> },
            { key: 'a', header: 'Action', render: (e) => <span className="font-medium">{e.action} {e.entity}</span> },
            { key: 'd', header: 'Details', render: (e) => <span className="text-ink-600 dark:text-ink-300">{e.details}</span> },
          ]} />
      </div>
    </div>
  );
}
