/** Dates are stored as ISO calendar strings 'YYYY-MM-DD' (no time zone), which sort lexically. */
export type ISODate = string;

const pad = (n: number) => String(n).padStart(2, '0');

export function toISO(d: Date): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseISO(s: ISODate): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

let fixedToday: ISODate | null = null;
/** For tests: pin "today". */
export function setToday(d: ISODate | null) { fixedToday = d; }
export function today(): ISODate { return fixedToday ?? toISO(new Date()); }

export function isValidISO(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = parseISO(s);
  return toISO(d) === s;
}

export function addDays(s: ISODate, n: number): ISODate {
  const d = parseISO(s);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export function daysInMonth(y: number, m1: number): number {
  return new Date(y, m1, 0).getDate();
}

/** Add months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: ISODate, n: number): ISODate {
  const [y, m, d] = s.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(d, daysInMonth(ny, nm)))}`;
}

export function startOfMonth(s: ISODate): ISODate { return s.slice(0, 8) + '01'; }
export function endOfMonth(s: ISODate): ISODate {
  const [y, m] = s.split('-').map(Number);
  return `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`;
}

export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((parseISO(a).getTime() - parseISO(b).getTime()) / 86400000);
}

export function minDate(a: ISODate, b: ISODate) { return a < b ? a : b; }
export function maxDate(a: ISODate, b: ISODate) { return a > b ? a : b; }

/** Financial year containing date, given FY end as month/day (e.g. 3/31). */
export function financialYear(date: ISODate, fyEndMonth: number, fyEndDay: number): { start: ISODate; end: ISODate } {
  const y = Number(date.slice(0, 4));
  let end = `${y}-${pad(fyEndMonth)}-${pad(Math.min(fyEndDay, daysInMonth(y, fyEndMonth)))}`;
  if (end < date) end = `${y + 1}-${pad(fyEndMonth)}-${pad(Math.min(fyEndDay, daysInMonth(y + 1, fyEndMonth)))}`;
  const prevEnd = addMonths(end, -12);
  return { start: addDays(endOfMonthIf(prevEnd, fyEndDay), 1), end };
}
function endOfMonthIf(s: ISODate, fyEndDay: number) {
  return fyEndDay >= 28 ? endOfMonth(s) : s;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function fmtDate(s: ISODate | undefined | null): string {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
export function fmtMonth(s: ISODate): string {
  const [y, m] = s.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** List of month starts from start..end inclusive. */
export function monthRange(start: ISODate, end: ISODate): ISODate[] {
  const out: ISODate[] = [];
  let cur = startOfMonth(start);
  while (cur <= end) { out.push(cur); cur = addMonths(cur, 1); }
  return out;
}
