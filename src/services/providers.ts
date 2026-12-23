/**
 * External integrations, all behind interfaces. Only "Demo" implementations exist:
 * nothing here talks to a real bank, payment processor, payroll bureau or HMRC.
 */
import type { Currency, StatementLine } from '../db/types';
import { addDays, type ISODate } from '../lib/dates';

export interface BankFeedProvider {
  readonly name: string;
  readonly demo: true;
  fetchTransactions(bankAccountId: string, since: ISODate, until: ISODate, seed: number): Promise<Omit<StatementLine, 'id' | 'reconciled' | 'matchedLineIds' | 'createdJournalIds'>[]>;
}

export interface ExchangeRateProvider {
  readonly name: string;
  readonly demo: true;
  latest(): Promise<Omit<Currency, 'updatedAt'>[]>;
}

export interface VatSubmission { vrn: string; periodKey: string; boxes: Record<string, number> }
export interface VatFilingProvider {
  readonly name: string;
  readonly demo: true;
  submit(sub: VatSubmission): Promise<{ receiptId: string; processedAt: string; message: string }>;
}

export interface EmailProvider {
  readonly name: string;
  readonly demo: true;
  send(to: string, subject: string, body: string): Promise<{ id: string }>;
}

export interface PlanBillingProvider {
  readonly name: string;
  readonly demo: true;
  changePlan(plan: string): Promise<{ ok: true; reference: string }>;
}

/* ------------ Demo implementations ------------ */

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const FEED_SAMPLES: { d: string; min: number; max: number; sign: 1 | -1 }[] = [
  { d: 'CARD PAYMENT COFFEE CORNER', min: 280, max: 1450, sign: -1 },
  { d: 'DD CLOUDNEST SOFTWARE', min: 2400, max: 2400, sign: -1 },
  { d: 'CARD PAYMENT RAILWAY TICKETS', min: 1800, max: 9600, sign: -1 },
  { d: 'MONTHLY ACCOUNT FEE', min: 650, max: 650, sign: -1 },
  { d: 'CARD PAYMENT STATIONERY HUT', min: 900, max: 6200, sign: -1 },
  { d: 'INTEREST PAID', min: 120, max: 900, sign: 1 },
  { d: 'FASTER PAYMENT RECEIVED', min: 15000, max: 240000, sign: 1 },
  { d: 'CARD PAYMENT PARCEL POINT', min: 450, max: 3200, sign: -1 },
];

export const demoBankFeed: BankFeedProvider = {
  name: 'Demo Bank Feed',
  demo: true,
  async fetchTransactions(bankAccountId, since, until, seed) {
    const r = rng(seed);
    const out: Awaited<ReturnType<BankFeedProvider['fetchTransactions']>> = [];
    const n = 3 + Math.floor(r() * 4);
    for (let i = 0; i < n; i++) {
      const s = FEED_SAMPLES[Math.floor(r() * FEED_SAMPLES.length)];
      const span = Math.max(0, Math.round((new Date(until).getTime() - new Date(since).getTime()) / 86400000));
      const date = addDays(since, Math.floor(r() * (span + 1)));
      const amount = Math.round(s.min + r() * (s.max - s.min)) * s.sign;
      out.push({ bankAccountId, date: date > until ? until : date, description: s.d, reference: `DEMO${Math.floor(r() * 1e6)}`, amount, source: 'FEED' });
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : 1));
  },
};

export const DEMO_CURRENCIES: Omit<Currency, 'updatedAt'>[] = [
  { code: 'GBP', name: 'Pound sterling', rate: 1 },
  { code: 'EUR', name: 'Euro', rate: 0.8571 },
  { code: 'USD', name: 'US dollar', rate: 0.7874 },
  { code: 'CAD', name: 'Canadian dollar', rate: 0.5714 },
  { code: 'AUD', name: 'Australian dollar', rate: 0.5128 },
  { code: 'SEK', name: 'Swedish krona', rate: 0.0741 },
];

export const demoRates: ExchangeRateProvider = {
  name: 'Demo Rates',
  demo: true,
  async latest() {
    // small deterministic wobble so "refresh" visibly does something
    const t = Math.floor(Date.now() / 86400000);
    return DEMO_CURRENCIES.map((c, i) => ({ ...c, rate: c.code === 'GBP' ? 1 : Math.round(c.rate * (1 + Math.sin(t + i) * 0.01) * 10000) / 10000 }));
  },
};

export const demoHmrc: VatFilingProvider = {
  name: 'Demo HMRC Gateway',
  demo: true,
  async submit(sub) {
    await new Promise((r) => setTimeout(r, 300));
    if (!/^GB?\d{9}$/.test(sub.vrn.replace(/\s/g, ''))) throw new Error('Demo gateway: VAT number must be 9 digits (optionally prefixed GB)');
    return {
      receiptId: `DEMO-${sub.periodKey}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
      processedAt: new Date().toISOString(),
      message: 'Simulated submission accepted. Nothing was sent to HMRC.',
    };
  },
};

export const demoEmail: EmailProvider = {
  name: 'Demo Email',
  demo: true,
  async send() {
    await new Promise((r) => setTimeout(r, 150));
    return { id: `DEMO-MAIL-${Date.now()}` };
  },
};

export const demoBilling: PlanBillingProvider = {
  name: 'Demo Billing',
  demo: true,
  async changePlan(plan) {
    await new Promise((r) => setTimeout(r, 200));
    return { ok: true, reference: `DEMO-SUB-${plan}-${Date.now().toString(36).toUpperCase()}` };
  },
};
