import { db } from '../db/db';
import { uid } from '../lib/id';
import { getSession } from '../state/session';

export async function audit(action: string, entity: string, entityId?: string, details?: string) {
  const s = getSession();
  await db.audit.add({
    id: uid('au_'),
    at: new Date().toISOString(),
    user: s?.userName ?? 'System',
    role: s?.role ?? 'SYSTEM',
    action, entity, entityId, details,
  });
}
