import { db } from '../../src/db/db';
import { createBankAccount, createCompany } from '../../src/services/company';
import { setSession } from '../../src/state/session';

export async function freshCompany(settings: Record<string, unknown> = {}) {
  setSession({ userName: 'Test Owner', role: 'OWNER' });
  const id = await createCompany('Test Co Ltd', { settings: { conversionDate: '2026-01-01', fyEndMonth: 12, fyEndDay: 31, vatNumber: 'GB123456789', vatFirstPeriodStart: '2026-01-01', ...settings } });
  const bank = await createBankAccount({ name: 'Current account', code: '1000', statementOpening: 0 });
  return { id, bank, db };
}
