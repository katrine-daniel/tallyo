import type { Role } from '../db/types';

export interface Session { userName: string; role: Role }
const KEY = 'tallyo.session';

let memory: Session | null = null;

function storage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

export function getSession(): Session | null {
  const s = storage();
  if (s) {
    const raw = s.getItem(KEY);
    if (raw) try { return JSON.parse(raw) as Session; } catch { /* ignore */ }
    return null;
  }
  return memory;
}

export function setSession(sess: Session | null) {
  memory = sess;
  const s = storage();
  if (!s) return;
  if (sess) s.setItem(KEY, JSON.stringify(sess)); else s.removeItem(KEY);
}

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: 'Owner', ACCOUNTANT: 'Accountant', BOOKKEEPER: 'Bookkeeper', SALES: 'Sales', READONLY: 'Read-only',
};

export type Permission =
  | 'view' | 'sales' | 'purchases' | 'bank' | 'journals' | 'reports' | 'vat' | 'payroll' | 'assets'
  | 'settings' | 'users' | 'lock' | 'yearEnd' | 'billing' | 'data' | 'contacts' | 'projects';

const MATRIX: Record<Role, Permission[]> = {
  OWNER: ['view', 'sales', 'purchases', 'bank', 'journals', 'reports', 'vat', 'payroll', 'assets', 'settings', 'users', 'lock', 'yearEnd', 'billing', 'data', 'contacts', 'projects'],
  ACCOUNTANT: ['view', 'sales', 'purchases', 'bank', 'journals', 'reports', 'vat', 'payroll', 'assets', 'settings', 'lock', 'yearEnd', 'data', 'contacts', 'projects'],
  BOOKKEEPER: ['view', 'sales', 'purchases', 'bank', 'journals', 'reports', 'vat', 'assets', 'contacts', 'projects'],
  SALES: ['view', 'sales', 'contacts', 'projects'],
  READONLY: ['view', 'reports'],
};

export function can(role: Role | undefined, p: Permission): boolean {
  if (!role) return false;
  return MATRIX[role].includes(p);
}

export const ROLE_DESCRIPTION: Record<Role, string> = {
  OWNER: 'Everything, including users, billing and period locks.',
  ACCOUNTANT: 'All accounting, VAT, payroll, locks and year-end. No billing or user admin.',
  BOOKKEEPER: 'Day-to-day sales, purchases, bank, journals and VAT preparation.',
  SALES: 'Quotes, invoices, contacts and projects only.',
  READONLY: 'View everything and run reports. Cannot change data.',
};
