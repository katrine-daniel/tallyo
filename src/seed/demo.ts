/**
 * Demo company generator. Everything is posted through the same services the UI uses,
 * so seed entries obey every ledger rule (balanced, immutable, VAT-locked periods, etc).
 * All names, numbers and addresses are fictional.
 */
import { db, meta } from '../db/db';
import type { Contact, DocLine, Employee, Item } from '../db/types';
import { addDays, addMonths, endOfMonth, startOfMonth, today as todayFn, diffDays } from '../lib/dates';
import { uid } from '../lib/id';
import { toBase } from '../lib/money';
import { setSession, getSession } from '../state/session';
import { postOpeningBalances, recordExpense, saveContact, fileVatReturn } from '../services/accounting';
import { registerAsset, runDepreciation } from '../services/assets';
import { postBankTransaction, saveRule, transfer } from '../services/bank';
import { createBankAccount, createCompany, getSettings, tx } from '../services/company';
import { allocateCredit, recordPayment } from '../services/payments';
import { approveDoc, docBalances, saveDoc, setQuoteStatus, voidDoc } from '../services/docs';
import { draftPayRun, payLiability, payRunTotals, postPayRun } from '../services/payroll';
import { saveProject, saveRecurring, logTime } from '../services/recurring';
import { saveItem } from '../services/inventory';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CUSTOMERS = [
  'Fernhill Bakery Co', 'Quayside Dental Practice', 'Marlowe & Finch Solicitors', 'Brackenridge Cycles', 'Oakhaven Veterinary Clinic',
  'Tidewater Yoga Studio', 'Copperleaf Coffee Roasters', 'Saltmarsh Brewing Company', 'Larkspur Interiors', 'Northgate Physio',
  'Wren & Willow Florists', 'Kestrel Climbing Centre', 'Bluebell Nursery School', 'Hollowbrook Farm Shop', 'Ashcombe Estate Agents',
  'Driftwood Surf School', 'Granary Wharf Hotel', 'Pennyroyal Pharmacy', 'Thistledown Theatre Trust', 'Ironbridge Fitness',
  'Moorland Tea Rooms', 'Sable & Stone Architects', 'Lantern Bookshop', 'Atelier Nordlys AS', 'Bluefin Outfitters Inc',
];
const SUPPLIERS: [string, string, string][] = [
  ['Ropewalk Properties', 'acc_6120', 'S20P'], ['CloudNest Software', 'acc_6060', 'S20P'], ['Signalwave Telecom', 'acc_6150', 'S20P'],
  ['Paperworks Wholesale', 'acc_5010', 'S20P'], ['Inkwell Print Supplies', 'acc_5010', 'S20P'], ['Brightline Energy', 'acc_6070', 'R5P'],
  ['Harbour Insurance Brokers', 'acc_6050', 'EXP'], ['Ledgerhouse Accountants', 'acc_6030', 'S20P'], ['Pixel & Grain Studio', 'acc_5100', 'S20P'],
  ['Swiftparcel Couriers', 'acc_5200', 'S20P'], ['Merchandise Makers Ltd', 'acc_5010', 'S20P'], ['Sparkclean Services', 'acc_6020', 'S20P'],
  ['Techhaus Computers', 'acc_1510', 'S20P'], ['Office Habitat Furniture', 'acc_1530', 'S20P'], ['Westcountry Fuel Cards', 'acc_6080', 'S20P'],
];
const STREETS = ['High Street', 'Mill Lane', 'Station Road', 'Church Walk', 'Harbour Row', 'Quarry Hill', 'Orchard Close', 'King Street'];
const TOWNS: [string, string][] = [['Bristol', 'BS1'], ['Bath', 'BA1'], ['Cardiff', 'CF10'], ['Exeter', 'EX1'], ['Gloucester', 'GL1'], ['Swindon', 'SN1'], ['Taunton', 'TA1']];

const SERVICES: [string, string, number][] = [
  ['BRAND', 'Brand identity package', 540000], ['LOGO', 'Logo design', 180000], ['WEBDAY', 'Web design (day rate)', 78000],
  ['COPY', 'Copywriting (per hour)', 9000], ['PHOTO', 'Product photography (half day)', 102000], ['SOCIAL', 'Social media content pack', 108000],
  ['MOTION', 'Motion graphics (per second)', 5400], ['CONSULT', 'Creative consultancy (per hour)', 14400], ['RETAIN', 'Monthly design retainer', 300000],
  ['SIGN', 'Signage design', 144000], ['PACK', 'Packaging design', 288000], ['MAINT', 'Website maintenance (month)', 54000],
];
const GOODS: [string, string, number, number, number][] = [
  // code, name, sale price, purchase cost, opening qty
  ['BC500', 'Business cards (box of 500)', 4500, 1800, 120], ['FLY1K', 'A5 flyers (1,000)', 12000, 5200, 60],
  ['ROLL', 'Roller banner', 14500, 6400, 30], ['MUG', 'Branded mug', 950, 380, 400], ['TOTE', 'Printed tote bag', 750, 290, 500],
  ['NOTE', 'Branded notebook', 1250, 520, 300], ['STICK', 'Sticker sheet', 350, 110, 800], ['POSTA2', 'A2 poster', 1800, 650, 200],
];
const EMPLOYEES: [string, number, string, string][] = [
  ['Morgan Ashby', 3600000, '1257L', 'Director'], ['Rhiannon Pryce', 3600000, '1257L', 'Senior designer'],
  ['Tomasz Wilk', 2950000, '1257L', 'Designer'], ['Esme Rutherford', 2600000, '1257L', 'Account manager'], ['Kai Mensah', 2250000, 'BR', 'Studio assistant'],
];

export interface SeedProgress { (pct: number, label: string): void }

/** Build the demo company. `todayOverride` lets tests pin the calendar. */
export async function seedDemoCompany(onProgress: SeedProgress = () => {}, todayOverride?: string): Promise<string> {
  const prevSession = getSession();
  setSession({ userName: 'Demo setup', role: 'OWNER' });
  try {
    return await build(onProgress, todayOverride ?? todayFn());
  } finally {
    setSession(prevSession);
  }
}

async function build(progress: SeedProgress, TODAY: string): Promise<string> {
  const r = rng(20260415);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const between = (a: number, b: number) => Math.round(a + r() * (b - a));

  const start = addMonths(startOfMonth(TODAY), -11);
  const fyEnd = addDays(addMonths(start, 12), -1);
  const yesterday = addDays(TODAY, -1);
  progress(2, 'Creating company');

  const companyId = await createCompany('Harbourlight Studio Ltd', {
    demo: true,
    plan: 'PRO',
    settings: {
      legalName: 'Harbourlight Studio Ltd', industry: 'Design and print', companyNumber: '09999123',
      address: { line1: 'Unit 4, Ropewalk Yard', line2: 'Cumberland Basin', city: 'Bristol', postcode: 'BS1 6ZZ', country: 'United Kingdom' },
      email: 'accounts@harbourlight.example.test', phone: '0117 496 0000',
      fyEndMonth: Number(fyEnd.slice(5, 7)), fyEndDay: Number(fyEnd.slice(8, 10)),
      vatRegistered: true, vatNumber: 'GB999123456', vatScheme: 'STANDARD', vatPeriodMonths: 3, vatFirstPeriodStart: start,
      conversionDate: start, isDemo: true,
      setup: { company: true, financial: true, vat: true, chart: true, bank: true, opening: true, branding: true, contacts: true, users: true },
    },
  });

  const current = await createBankAccount({ name: 'Business Current Account', code: '1000', sortCode: '99-41-07', accountNumber: '40112233', statementOpening: 6850000, feed: 'DEMO', colour: '#136f60' });
  const savings = await createBankAccount({ name: 'Business Reserve Account', code: '1010', sortCode: '99-41-07', accountNumber: '40114455', statementOpening: 2500000, feed: 'NONE', colour: '#f4683f' });

  /* ---------- contacts, items, employees ---------- */
  progress(6, 'Adding contacts and products');
  const customers: Contact[] = [];
  const suppliers: (Contact & { acc: string; tax: string })[] = [];
  await tx(async () => {
    for (const [i, name] of CUSTOMERS.entries()) {
      const [town, pc] = TOWNS[i % TOWNS.length];
      const foreign = name.endsWith(' AS') ? 'EUR' : name.endsWith(' Inc') ? 'USD' : 'GBP';
      const slug = name.toLowerCase().replace(/[^a-z]+/g, '').slice(0, 14);
      customers.push(await saveContact({
        name, isCustomer: true, isSupplier: false, email: `accounts@${slug}.example.test`, phone: `0117 496 ${String(1000 + i * 37).slice(-4)}`,
        contactPerson: pick(['Hannah', 'Owen', 'Fatima', 'Liam', 'Grace', 'Arjun', 'Isla', 'Callum']) + ' ' + pick(['Hughes', 'Patel', 'Jones', 'Byrne', 'Clarke', 'Evans']),
        address: foreign === 'EUR' ? { line1: 'Strandgata 12', city: 'Bergen', postcode: '5013', country: 'Norway' } : foreign === 'USD' ? { line1: '88 Pier Avenue', city: 'Portland, ME', postcode: '04101', country: 'United States' } : { line1: `${between(1, 140)} ${pick(STREETS)}`, city: town, postcode: `${pc} ${between(1, 9)}ZZ`, country: 'United Kingdom' },
        currency: foreign, paymentTermsDays: pick([14, 30, 30, 30]), defaultTaxCode: foreign === 'GBP' ? 'S20' : 'ZS',
      }));
    }
    for (const [i, [name, acc, tax]] of SUPPLIERS.entries()) {
      const slug = name.toLowerCase().replace(/[^a-z]+/g, '').slice(0, 14);
      const c = await saveContact({ name, isCustomer: false, isSupplier: true, email: `billing@${slug}.example.test`, currency: 'GBP', paymentTermsDays: 30, defaultAccountId: acc, defaultTaxCode: tax, address: { line1: `${10 + i} ${pick(STREETS)}`, city: TOWNS[i % TOWNS.length][0], country: 'United Kingdom' } });
      suppliers.push({ ...c, acc, tax });
    }
  });
  const sup = (name: string) => suppliers.find((s) => s.name === name)!;

  const items: Item[] = [];
  await tx(async () => {
    for (const [code, name, price] of SERVICES) items.push(await saveItem({ code, name, sells: true, buys: false, salePrice: price, saleAccountId: 'acc_4000', saleTaxCode: 'S20', purchasePrice: 0, tracked: false }));
    for (const [code, name, price, cost] of GOODS) items.push(await saveItem({ code, name, sells: true, buys: true, salePrice: price, saleAccountId: 'acc_4010', saleTaxCode: 'S20', purchasePrice: cost, purchaseAccountId: 'acc_5010', purchaseTaxCode: 'S20P', tracked: true, reorderLevel: 20 }));
    for (const [i, [name, salary, code, role]] of EMPLOYEES.entries()) {
      const e: Employee = { id: uid('emp_'), name, niNumber: `QQ ${String(12 + i * 11).padStart(2, '0')} ${String(34 + i * 7).padStart(2, '0')} ${String(56 + i).padStart(2, '0')} C`, taxCode: code, annualSalary: salary, pensionBp: 500, employerPensionBp: 300, startDate: addMonths(start, -12 - i * 5), active: true, role };
      await db.employees.add(e);
    }
  });
  const goods = items.filter((i) => i.tracked);
  const services = items.filter((i) => !i.tracked);

  /* ---------- opening balances (day before conversion) ---------- */
  progress(10, 'Posting opening balances');
  const stockValue = GOODS.reduce((t, g) => t + g[3] * g[4], 0);
  await tx(async () => {
    const ob = await postOpeningBalances([
      { accountId: current.id, debit: 6850000, credit: 0 },
      { accountId: savings.id, debit: 2500000, credit: 0 },
      { accountId: 'acc_1500', debit: 680000, credit: 0 }, { accountId: 'acc_1505', debit: 0, credit: 210000 },
      { accountId: 'acc_1510', debit: 960000, credit: 0 }, { accountId: 'acc_1515', debit: 0, credit: 320000 },
      { accountId: 'acc_1520', debit: 1800000, credit: 0 }, { accountId: 'acc_1525', debit: 0, credit: 600000 },
      { accountId: 'acc_1200', debit: stockValue, credit: 0 },
      { accountId: 'acc_2200', debit: 0, credit: 320000 },
      { accountId: 'acc_2500', debit: 0, credit: 1500000 },
      { accountId: 'acc_2400', debit: 0, credit: 200000 },
      { accountId: 'acc_3000', debit: 0, credit: 10000 },
      { accountId: 'acc_3100', debit: 0, credit: 6850000 + 2500000 + 680000 - 210000 + 960000 - 320000 + 1800000 - 600000 + stockValue - 320000 - 1500000 - 200000 - 10000 },
    ]);
    for (const [i, g] of GOODS.entries()) {
      await db.stockMoves.add({ id: uid('sm_'), itemId: goods[i].id, date: addDays(start, -1), qty: g[4], totalCost: g[3] * g[4], journalId: ob!.id, kind: 'OPENING' });
    }
    const assetBase = { residual: 0, openingAccum: 0, depStart: start } as const;
    await registerAsset({ ...assetBase, name: 'Large-format printer', assetAccountId: 'acc_1500', accumAccountId: 'acc_1505', expenseAccountId: 'acc_6300', purchaseDate: addMonths(start, -18), cost: 680000, openingAccum: 210000, method: 'SL', lifeMonths: 60 });
    await registerAsset({ ...assetBase, name: 'Design workstations (4)', assetAccountId: 'acc_1510', accumAccountId: 'acc_1515', expenseAccountId: 'acc_6300', purchaseDate: addMonths(start, -12), cost: 960000, openingAccum: 320000, method: 'SL', lifeMonths: 36 });
    await registerAsset({ ...assetBase, name: 'Delivery van', assetAccountId: 'acc_1520', accumAccountId: 'acc_1525', expenseAccountId: 'acc_6300', purchaseDate: addMonths(start, -16), cost: 1800000, openingAccum: 600000, method: 'DB', rateBp: 2500, residual: 200000 });
  });

  /* ---------- event schedule ---------- */
  type Ev = { date: string; seq: number; label: string; run: () => Promise<void>; outsideTx?: boolean };
  const events: Ev[] = [];
  let seq = 0;
  const at = (date: string, label: string, run: () => Promise<void>, outsideTx = false) => { if (date < TODAY) events.push({ date, seq: seq++, label, run, outsideTx }); };
  const span = diffDays(yesterday, start);
  const dateAt = (i: number, n: number, jitter: number) => { const d = addDays(start, Math.min(span, Math.max(0, Math.floor((i * span) / n) + between(-jitter, jitter)))); return d > yesterday ? yesterday : d; };

  const lineFor = (it: Item, qty: number, taxCode: string, extra: Partial<DocLine> = {}) => ({ itemId: it.id, description: it.name, qty, unitPrice: it.salePrice, accountId: it.saleAccountId!, taxCode, ...extra });

  // Projects (some invoice lines are tagged to them)
  const projects = [
    await saveProject({ name: 'Copperleaf rebrand', contactId: customers[6].id, status: 'ACTIVE', budget: 850000, hourlyRate: 7500, deadline: addMonths(TODAY, 2) }),
    await saveProject({ name: 'Granary Wharf website', contactId: customers[16].id, status: 'ACTIVE', budget: 1200000, hourlyRate: 6500, deadline: addMonths(TODAY, 1) }),
    await saveProject({ name: 'Saltmarsh can labels', contactId: customers[7].id, status: 'COMPLETED', budget: 400000, hourlyRate: 7000 }),
  ];

  /* Sales invoices: exactly 120 */
  const invCount = 120;
  const plans: { i: number; date: string }[] = [];
  for (let i = 0; i < invCount; i++) plans.push({ i, date: dateAt(i, invCount, 3) });
  const invoiceIds: string[] = [];
  for (const p of plans) {
    at(p.date, `invoice ${p.i}`, async () => {
      const i = p.i;
      const c = i % 41 === 7 ? customers[23] : i % 37 === 11 ? customers[24] : customers[Math.floor(r() * 23)];
      const foreign = c.currency !== 'GBP';
      const tax = foreign ? 'ZS' : 'S20';
      const lines = [] as ReturnType<typeof lineFor>[];
      const nLines = 1 + Math.floor(r() * 3);
      for (let k = 0; k < nLines; k++) {
        if (r() < 0.35) {
          const g = pick(goods);
          lines.push(lineFor(g, ['BC500', 'FLY1K', 'ROLL'].includes(g.code) ? pick([1, 2, 3, 5]) : pick([5, 10, 20, 25]), tax, { accountId: foreign ? 'acc_4020' : 'acc_4010' }));
        } else {
          const s = pick(services);
          const qty = s.code === 'COPY' || s.code === 'CONSULT' ? between(6, 30) : s.code === 'MOTION' ? between(30, 90) : s.code === 'WEBDAY' ? pick([2, 3, 4, 5, 2.5]) : 1;
          const proj = c.id === projects[0].contactId ? projects[0].id : c.id === projects[1].contactId ? projects[1].id : c.id === projects[2].contactId ? projects[2].id : undefined;
          lines.push(lineFor(s, qty, tax, { accountId: foreign ? 'acc_4020' : 'acc_4000', projectId: proj, discountBp: r() < 0.1 ? 1000 : undefined }));
        }
      }
      const rate = c.currency === 'EUR' ? 0.86 + r() * 0.02 : c.currency === 'USD' ? 0.78 + r() * 0.02 : 1;
      const d = await saveDoc({ kind: 'INV', contactId: c.id, date: p.date, dueDate: addDays(p.date, c.paymentTermsDays ?? 30), reference: r() < 0.5 ? `PO ${between(1000, 9999)}` : undefined, currency: c.currency, rate: Math.round(rate * 10000) / 10000, amountsAre: 'EXCLUSIVE', lines });
      invoiceIds.push(d.id);
      const age = diffDays(TODAY, p.date);
      if (age < 9 && i % 3 === 0) return; // stays draft
      await approveDoc(d.id);
      if (i === 15 || i === 77) { at(addDays(p.date, 1), `void ${i}`, async () => { await voidDoc(d.id, 'raised in error'); }); return; }
      const doc = (await db.docs.get(d.id))!;
      const due = doc.dueDate!;
      const roll = r();
      const payAt = (when: string, frac: number) => { const date = when <= p.date ? addDays(p.date, 1) : when; at(date, `pay inv ${i}`, async () => {
        const cur = (await db.docs.get(d.id))!;
        const bal = await docBalances(cur);
        if (bal.outstanding <= 0) return;
        const amount = frac >= 1 ? bal.outstanding : Math.min(bal.outstanding, Math.round((cur.total * frac) / 100) * 100);
        const bankAmount = cur.currency !== 'GBP' ? toBase(amount, cur.rate * (1 + (r() - 0.5) * 0.04)) : undefined;
        await recordPayment({ date, bankAccountId: current.id, allocations: [{ docId: d.id, amount }], bankAmount, reference: `${cur.number}` });
      }); };
      if (i < 4 && roll < 0.6) return; // very old, unpaid (90+ days)
      if (roll < 0.08) return; // overdue, unpaid
      if (roll < 0.16) { payAt(addDays(due, between(-5, 10)), 0.5); return; } // part paid
      if (roll < 0.22) { payAt(addDays(due, between(-10, 0)), 0.4); payAt(addDays(due, between(15, 30)), 1); return; } // two instalments
      payAt(addDays(due, between(-12, 14)), 1);
    });
  }

  /* Purchase bills: exactly 80 */
  const billSpecs: { date: string; supplier: string; lines: Omit<DocLine, 'id'>[]; asset?: { name: string; asset: string; accum: string; life: number } }[] = [];
  for (let m = 0; m < 12; m++) {
    const ms = addMonths(start, m);
    billSpecs.push({ date: ms, supplier: 'Ropewalk Properties', lines: [{ description: 'Studio rent', qty: 1, unitPrice: 210000, accountId: 'acc_6120', taxCode: 'S20P' }] });
    billSpecs.push({ date: addDays(ms, 2), supplier: 'CloudNest Software', lines: [{ description: 'Design suite licences', qty: 5, unitPrice: 4800, accountId: 'acc_6060', taxCode: 'S20P' }] });
    billSpecs.push({ date: addDays(ms, 4), supplier: 'Signalwave Telecom', lines: [{ description: 'Broadband and mobiles', qty: 1, unitPrice: between(14000, 17500), accountId: 'acc_6150', taxCode: 'S20P' }] });
  }
  for (let k = 0; k < 16; k++) {
    const g1 = goods[k % goods.length];
    const g2 = goods[(k + 3) % goods.length];
    const supName = k % 3 === 0 ? 'Merchandise Makers Ltd' : k % 3 === 1 ? 'Paperworks Wholesale' : 'Inkwell Print Supplies';
    billSpecs.push({ date: addDays(start, Math.floor((k * 340) / 16) + 6), supplier: supName, lines: [
      { itemId: g1.id, description: g1.name, qty: GOODS[k % 8][4] / 2, unitPrice: g1.purchasePrice, accountId: 'acc_1200', taxCode: 'S20P' },
      { itemId: g2.id, description: g2.name, qty: GOODS[(k + 3) % 8][4] / 4, unitPrice: g2.purchasePrice, accountId: 'acc_1200', taxCode: 'S20P' },
    ] });
  }
  for (let q = 0; q < 4; q++) billSpecs.push({ date: addDays(addMonths(start, q * 3), 20), supplier: 'Brightline Energy', lines: [{ description: 'Electricity (quarter)', qty: 1, unitPrice: between(52000, 78000), accountId: 'acc_6070', taxCode: 'R5P' }] });
  billSpecs.push({ date: addDays(start, 10), supplier: 'Harbour Insurance Brokers', lines: [{ description: 'Business insurance (annual)', qty: 1, unitPrice: 186000, accountId: 'acc_6050', taxCode: 'EXP' }] });
  for (let q = 0; q < 4; q++) billSpecs.push({ date: addDays(addMonths(start, q * 3 + 1), 12), supplier: 'Ledgerhouse Accountants', lines: [{ description: 'Quarterly bookkeeping review', qty: 1, unitPrice: 45000, accountId: 'acc_6030', taxCode: 'S20P' }] });
  for (let k = 0; k < 8; k++) billSpecs.push({ date: addDays(start, 18 + k * 41), supplier: 'Pixel & Grain Studio', lines: [{ description: 'Freelance illustration', qty: between(4, 14), unitPrice: 4500, accountId: 'acc_5100', taxCode: 'S20P', projectId: k % 2 ? projects[0].id : projects[1].id }] });
  for (let k = 0; k < 4; k++) billSpecs.push({ date: addDays(start, 25 + k * 80), supplier: 'Swiftparcel Couriers', lines: [{ description: 'Courier account', qty: 1, unitPrice: between(6000, 19000), accountId: 'acc_5200', taxCode: 'S20P' }] });
  for (let k = 0; k < 3; k++) billSpecs.push({ date: addDays(start, 8 + k * 110), supplier: 'Sparkclean Services', lines: [{ description: 'Studio cleaning (quarter)', qty: 1, unitPrice: 32000, accountId: 'acc_6020', taxCode: 'S20P' }] });
  billSpecs.push({ date: addDays(start, 95), supplier: 'Techhaus Computers', lines: [{ description: 'Laptops for design team (3)', qty: 3, unitPrice: 145000, accountId: 'acc_1510', taxCode: 'S20P' }], asset: { name: 'Design laptops (3)', asset: 'acc_1510', accum: 'acc_1515', life: 36 } });
  billSpecs.push({ date: addDays(start, 160), supplier: 'Office Habitat Furniture', lines: [{ description: 'Studio desks and storage', qty: 1, unitPrice: 384000, accountId: 'acc_1530', taxCode: 'S20P' }], asset: { name: 'Studio furniture', asset: 'acc_1530', accum: 'acc_1535', life: 84 } });
  billSpecs.push({ date: addDays(start, 230), supplier: 'Techhaus Computers', lines: [{ description: 'Colour-calibrated monitor', qty: 1, unitPrice: 112000, accountId: 'acc_1510', taxCode: 'S20P' }], asset: { name: 'Reference monitor', asset: 'acc_1510', accum: 'acc_1515', life: 48 } });
  // pad/trim to exactly 80 with fuel card bills
  let fk = 0;
  while (billSpecs.length < 80) { billSpecs.push({ date: addDays(start, 14 + fk * 31), supplier: 'Westcountry Fuel Cards', lines: [{ description: 'Fuel card statement', qty: 1, unitPrice: between(9000, 21000), accountId: 'acc_6080', taxCode: 'S20P' }] }); fk++; }
  if (billSpecs.length !== 80) throw new Error(`Seed bill plan has ${billSpecs.length} bills`);
  // keep every bill in the past (dates are deterministic so counts stay exact)
  for (const b of billSpecs) if (b.date > yesterday) b.date = addDays(yesterday, -between(0, 3));
  billSpecs.sort((a, b) => (a.date < b.date ? -1 : 1));

  billSpecs.forEach((b, bi) => {
    // Bills dated before today; stock bills must precede the sales that use them
    events.push({ date: b.date, seq: -100000 + bi, label: `bill ${bi}`, run: async () => {
      const s = sup(b.supplier);
      const d = await saveDoc({ kind: 'BILL', contactId: s.id, date: b.date, dueDate: addDays(b.date, 30), reference: `${b.supplier.split(' ')[0].toUpperCase()}-${between(10000, 99999)}`, currency: 'GBP', amountsAre: 'EXCLUSIVE', lines: b.lines });
      if (diffDays(TODAY, b.date) < 5 && bi % 2 === 0) return; // a couple awaiting approval
      await approveDoc(d.id);
      if (b.asset) await registerAsset({ name: b.asset.name, assetAccountId: b.asset.asset, accumAccountId: b.asset.accum, expenseAccountId: 'acc_6300', purchaseDate: b.date, cost: b.lines[0].qty * b.lines[0].unitPrice, residual: 0, method: 'SL', lifeMonths: b.asset.life, depStart: b.date, openingAccum: 0 });
      const due = addDays(b.date, 30);
      const payDate = addDays(due, between(-6, 2));
      if (bi % 23 === 5) return; // left unpaid (overdue)
      at(payDate, `pay bill ${bi}`, async () => {
        const cur = (await db.docs.get(d.id))!;
        const bal = await docBalances(cur);
        if (bal.outstanding > 0) await recordPayment({ date: payDate, bankAccountId: current.id, allocations: [{ docId: d.id, amount: bal.outstanding }], reference: cur.reference });
      });
    } });
  });

  /* Credit notes */
  const cnPlans = [{ m: 2, alloc: true }, { m: 5, alloc: true }, { m: 8, refund: true }, { m: 10, open: true }];
  for (const cp of cnPlans) {
    const date = addDays(addMonths(start, cp.m), 16);
    at(date, 'credit note', async () => {
      const target = (await db.docs.where('kind').equals('INV').toArray()).filter((d) => d.status === 'APPROVED' && d.currency === 'GBP' && d.date < date).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (!target) return;
      const cn = await saveDoc({ kind: 'SCN', contactId: target.contactId, date, reference: `Re ${target.number}`, currency: 'GBP', amountsAre: 'EXCLUSIVE', lines: [{ description: `Goodwill discount on ${target.number}`, qty: 1, unitPrice: Math.min(15000, Math.floor(target.net / 4)), accountId: 'acc_4000', taxCode: 'S20' }] });
      await approveDoc(cn.id);
      const fresh = (await db.docs.get(cn.id))!;
      if (cp.alloc) {
        const bal = await docBalances(target);
        await allocateCredit(cn.id, target.id, Math.min(fresh.total, bal.outstanding), date);
      } else if (cp.refund) {
        await recordPayment({ date: addDays(date, 3) < TODAY ? addDays(date, 3) : date, bankAccountId: current.id, allocations: [{ docId: cn.id, amount: fresh.total }], reference: `Refund ${fresh.number}` });
      }
    });
  }
  at(addDays(start, 200), 'supplier credit', async () => {
    const bill = (await db.docs.where('kind').equals('BILL').toArray()).find((d) => d.status === 'APPROVED' && d.date >= addDays(start, 185));
    if (!bill) return;
    const pcn = await saveDoc({ kind: 'PCN', contactId: bill.contactId, date: addDays(start, 200), reference: `Credit re ${bill.reference}`, currency: 'GBP', amountsAre: 'EXCLUSIVE', lines: [{ description: 'Service credit', qty: 1, unitPrice: 2500, accountId: bill.lines[0].accountId === 'acc_1200' ? 'acc_5010' : bill.lines[0].accountId, taxCode: 'S20P' }] });
    await approveDoc(pcn.id);
    const p = (await db.docs.get(pcn.id))!;
    await allocateCredit(pcn.id, bill.id, Math.min(p.total, (await docBalances(bill)).outstanding), addDays(start, 200));
  });

  /* Monthly: payroll, HMRC, pension, loan, bank fees, expenses, depreciation */
  for (let m = 0; m < 12; m++) {
    const ms = addMonths(start, m);
    const me = endOfMonth(ms);
    at(addDays(ms, 24), `payroll ${m}`, async () => {
      const run = await draftPayRun(ms, me, addDays(ms, 24));
      await postPayRun(run.id);
      const t = payRunTotals(run.lines);
      await payLiability('NET_WAGES', current.id, t.net, addDays(ms, 24));
      at(addDays(addMonths(ms, 1), 18), `hmrc ${m}`, async () => { await payLiability('PAYE_LIABILITY', current.id, t.paye + t.eeNI + t.erNI, addDays(addMonths(ms, 1), 18)); });
      at(addDays(addMonths(ms, 1), 9), `pension ${m}`, async () => { await payLiability('PENSION_LIABILITY', current.id, t.eePension + t.erPension, addDays(addMonths(ms, 1), 9)); });
    });
    at(addDays(ms, 14), `loan ${m}`, async () => {
      await postBankTransaction({ bankAccountId: current.id, date: addDays(ms, 14), direction: 'OUT', reference: 'Loan repayment', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_2500', taxCode: 'NOVAT', amount: 40000, description: 'Capital' }, { accountId: 'acc_6500', taxCode: 'NOVAT', amount: between(5000, 6500), description: 'Interest' }] });
    });
    at(addDays(ms, 27), `fees ${m}`, async () => {
      await postBankTransaction({ bankAccountId: current.id, date: addDays(ms, 27), direction: 'OUT', reference: 'MONTHLY ACCOUNT FEE', lines: [{ accountId: 'acc_6010', taxCode: 'EXP', amount: 650 + between(0, 900), description: 'Bank charges' }] });
    });
    for (let k = 0; k < 2; k++) {
      const d = addDays(ms, 4 + k * 12 + between(0, 3));
      at(d, 'expense', async () => {
        const kind = pick([
          { payee: 'Great Western Rail', desc: 'Train to client meeting', acc: 'acc_6160', tax: 'ZP', min: 2400, max: 11800 },
          { payee: 'Stationery Hut', desc: 'Studio stationery', acc: 'acc_6110', tax: 'S20P', min: 900, max: 6400 },
          { payee: 'Parcel Point', desc: 'Postage', acc: 'acc_6100', tax: 'ZP', min: 400, max: 2900 },
          { payee: 'Fuel Stop', desc: 'Fuel for van', acc: 'acc_6080', tax: 'S20P', min: 4500, max: 8500 },
          { payee: 'Corner Hardware', desc: 'Studio repairs', acc: 'acc_6130', tax: 'S20P', min: 1200, max: 7600 },
        ]);
        await recordExpense({ date: d, payee: kind.payee, description: kind.desc, accountId: kind.acc, taxCode: kind.tax, total: between(kind.min, kind.max), paidFrom: current.id });
      });
    }
    if (m % 4 === 1) {
      const d = addDays(ms, 11);
      at(d, 'expense claim', async () => {
        await recordExpense({ date: d, payee: 'Hotel Meridian', description: 'Overnight stay for trade show', accountId: 'acc_6160', taxCode: 'S20P', total: between(9800, 16500), paidFrom: 'acc_2250', claimant: 'Esme Rutherford' });
        at(addDays(d, 10), 'reimburse claim', async () => {
          const bal = (await db.lines.where('accountId').equals('acc_2250').toArray()).reduce((t, l) => t + l.credit - l.debit, 0);
          if (bal > 0) await postBankTransaction({ bankAccountId: current.id, date: addDays(d, 10), direction: 'OUT', reference: 'Expense claim E Rutherford', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_2250', taxCode: 'NOVAT', amount: bal }] });
        });
      });
    }
    at(me, `depreciation ${m}`, async () => { await runDepreciation(me); });
  }
  at(addDays(start, 20), 'pay old VAT', async () => { await postBankTransaction({ bankAccountId: current.id, date: addDays(start, 20), direction: 'OUT', reference: 'HMRC VAT', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_2200', taxCode: 'NOVAT', amount: 320000, description: 'VAT for previous quarter' }] }, 'VAT'); });
  at(addDays(start, 45), 'transfer', async () => { await transfer(current.id, savings.id, 1000000, addDays(start, 45), 'To reserve'); });
  at(addDays(start, 250), 'transfer back', async () => { await transfer(savings.id, current.id, 500000, addDays(start, 250), 'From reserve'); });
  for (const m of [5, 10]) at(addDays(addMonths(start, m), 6), 'dividend', async () => { await postBankTransaction({ bankAccountId: current.id, date: addDays(addMonths(start, m), 6), direction: 'OUT', reference: 'Interim dividend', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_3300', taxCode: 'NOVAT', amount: 600000, description: 'Dividend to shareholders' }] }); });
  for (const m of [3, 6, 9]) at(addDays(addMonths(start, m), 2), 'interest', async () => { await postBankTransaction({ bankAccountId: savings.id, date: addDays(addMonths(start, m), 2), direction: 'IN', reference: 'Interest', lines: [{ accountId: 'acc_4200', taxCode: 'EXS', amount: between(4000, 9000) }] }); });

  // VAT quarters: file 8 days after each quarter end, pay a month later (outside the main transaction for the demo gateway)
  for (let q = 1; q <= 4; q++) {
    const qEnd = addDays(addMonths(start, q * 3), -1);
    at(addDays(qEnd, 8), `file VAT q${q}`, async () => {
      const qStart = addMonths(start, (q - 1) * 3);
      const { ret } = await fileVatReturn(qStart, qEnd);
      const box5 = ret.boxes[5];
      at(addDays(qEnd, 36), `pay VAT q${q}`, async () => {
        await postBankTransaction({ bankAccountId: current.id, date: addDays(qEnd, 36), direction: box5 >= 0 ? 'OUT' : 'IN', reference: 'HMRC VAT', amountsAre: 'NOTAX', lines: [{ accountId: 'acc_2200', taxCode: 'NOVAT', amount: Math.abs(box5), description: `VAT return ${qStart} to ${qEnd}` }] }, 'VAT');
      });
    }, true);
  }

  // Quotes and purchase orders (not posted to the ledger)
  for (let k = 0; k < 6; k++) {
    const date = addDays(TODAY, -between(3, 50));
    at(date, 'quote', async () => {
      const c = customers[(k * 5 + 2) % 23];
      const q = await saveDoc({ kind: 'QUOTE', contactId: c.id, date, expiryDate: addDays(date, 30), reference: pick(['Spring campaign', 'New website', 'Packaging refresh', 'Event signage']), currency: 'GBP', amountsAre: 'EXCLUSIVE', lines: [lineFor(pick(services), 1, 'S20'), lineFor(pick(services), between(2, 6), 'S20')] });
      if (k === 1 || k === 4) await setQuoteStatus(q.id, 'ACCEPTED'); else if (k === 2) await setQuoteStatus(q.id, 'DECLINED'); else if (k !== 5) await setQuoteStatus(q.id, 'SENT');
    });
  }
  for (let k = 0; k < 3; k++) {
    const date = addDays(TODAY, -between(2, 20));
    at(date, 'po', async () => {
      const g = goods[k * 2];
      const po = await saveDoc({ kind: 'PO', contactId: sup('Merchandise Makers Ltd').id, date, reference: 'Restock', currency: 'GBP', amountsAre: 'EXCLUSIVE', lines: [{ itemId: g.id, description: g.name, qty: 50, unitPrice: g.purchasePrice, accountId: 'acc_1200', taxCode: 'S20P' }] });
      if (k > 0) await approveDoc(po.id);
    });
  }

  /* ---------- run events in date order, a month per transaction ---------- */
  progress(15, 'Posting a year of transactions');
  const total = events.length;
  let done = 0;
  while (events.length) {
    events.sort((a, b) => (a.date === b.date ? a.seq - b.seq : a.date < b.date ? -1 : 1));
    const month = events[0].date.slice(0, 7);
    if (events[0].outsideTx) {
      const ev = events.shift()!;
      await ev.run();
      done++;
      continue;
    }
    await tx(async () => {
      while (events.length) {
        events.sort((a, b) => (a.date === b.date ? a.seq - b.seq : a.date < b.date ? -1 : 1));
        const ev = events[0];
        if (ev.date.slice(0, 7) !== month || ev.outsideTx) break;
        events.shift();
        try { await ev.run(); } catch (e) { throw new Error(`Seed event "${ev.label}" on ${ev.date} failed: ${(e as Error).message}`); }
        done++;
      }
    });
    progress(15 + Math.round((done / Math.max(total, done + events.length)) * 65), `Posting ${month}`);
  }

  /* ---------- filler entertaining (no VAT) to reach exactly 300 bank statement lines ---------- */
  progress(82, 'Building bank statements');
  const UNRECONCILED_FEED = 8;
  const RECORDED_NOT_RECONCILED = 4;
  const countBankLines = async () => {
    const lines = await db.lines.where('accountId').equals(current.id).toArray();
    const voided = new Set<string>();
    for (const j of await db.journals.where('reversesId').above('').toArray()) { voided.add(j.id); voided.add(j.reversesId!); }
    const opening = new Set((await db.journals.where('source').equals('OPENING').toArray()).map((j) => j.id));
    return lines.filter((l) => !voided.has(l.journalId) && !opening.has(l.journalId));
  };
  let bankLines = await countBankLines();
  const filler = 300 - UNRECONCILED_FEED - bankLines.length;
  await tx(async () => {
    for (let k = 0; k < filler; k++) {
      const d = addDays(start, Math.floor(((k + 0.5) * (span - 1)) / Math.max(1, filler)));
      await recordExpense({ date: d, payee: pick(['Harbourside Cafe', 'The Quay Kitchen', 'Bridge Street Deli']), description: pick(['Client lunch', 'Client coffee meeting', 'Pitch meeting refreshments']), accountId: 'acc_6040', taxCode: 'NOVAT', total: between(1200, 6800), paidFrom: current.id });
    }
  });
  bankLines = await countBankLines();
  if (filler < 0) {
    // trim: should not happen with the schedule above, but never exceed 300
    bankLines = bankLines.slice(0, 300 - UNRECONCILED_FEED);
  }

  const journals = new Map((await db.journals.toArray()).map((j) => [j.id, j]));
  const contacts = new Map((await db.contacts.toArray()).map((c) => [c.id, c]));
  const recentReceipts = new Set(bankLines.filter((l) => l.debit > 0 && journals.get(l.journalId)?.source === 'PAYMENT').sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, RECORDED_NOT_RECONCILED).map((l) => l.id));
  await tx(async () => {
    const stmt = bankLines.map((l) => {
      const j = journals.get(l.journalId)!;
      const c = l.contactId ? contacts.get(l.contactId)?.name : undefined;
      const amount = l.debit - l.credit;
      const desc = (amount > 0 ? 'FASTER PAYMENT ' : j.source === 'EXPENSE' ? 'CARD PAYMENT ' : 'BANK PAYMENT ') + (c ?? l.description ?? j.narration).toUpperCase().slice(0, 34);
      const reconciled = !recentReceipts.has(l.id);
      return { id: uid('sl_'), bankAccountId: current.id, date: l.date, description: desc, reference: l.description?.slice(0, 18), amount, source: 'SEED' as const, reconciled: (reconciled ? 1 : 0) as 0 | 1, matchedLineIds: reconciled ? [l.id] : [], createdJournalIds: [], reconciledAt: reconciled ? new Date().toISOString() : undefined };
    });
    await db.statementLines.bulkAdd(stmt);
    // feed-only lines (nothing in the ledger yet)
    const outstanding = [] as { number: string; amount: number; name: string }[];
    for (const d of (await db.docs.where('status').equals('APPROVED').toArray()).filter((x) => x.kind === 'INV' && x.currency === 'GBP').sort((a, b) => (a.date < b.date ? 1 : -1))) {
      const b = await docBalances(d);
      if (b.outstanding === d.total && outstanding.length < 3) outstanding.push({ number: d.number, amount: b.outstanding, name: contacts.get(d.contactId)?.name ?? '' });
    }
    const feed: { desc: string; amount: number }[] = [
      ...outstanding.map((o) => ({ desc: `FASTER PAYMENT ${o.name.toUpperCase().slice(0, 20)} ${o.number}`, amount: o.amount })),
      { desc: 'CARD PAYMENT COFFEE CORNER', amount: -840 },
      { desc: 'MONTHLY ACCOUNT FEE', amount: -650 },
      { desc: 'CARD PAYMENT GREAT WESTERN RAILWAY', amount: -4620 },
      { desc: 'DD CLOUDNEST SOFTWARE', amount: -2400 },
      { desc: 'CARD PAYMENT STATIONERY HUT', amount: -2316 },
      { desc: 'CARD PAYMENT PARCEL POINT', amount: -1185 },
    ].slice(0, UNRECONCILED_FEED);
    for (const [k, f] of feed.entries()) await db.statementLines.add({ id: uid('sl_'), bankAccountId: current.id, date: addDays(TODAY, -Math.min(9, 1 + k)), description: f.desc, amount: f.amount, source: 'FEED', reconciled: 0, matchedLineIds: [], createdJournalIds: [] });
    // statement opening equals the ledger opening balance
  });

  /* ---------- rules, recurring, time, budget ---------- */
  progress(92, 'Adding rules, schedules and budgets');
  await tx(async () => {
    await saveRule({ name: 'Coffee meetings', direction: 'OUT', match: 'ANY', conditions: [{ field: 'description', op: 'contains', value: 'COFFEE' }], accountId: 'acc_6040', taxCode: 'NOVAT', priority: 1, active: true, description: 'Client coffee' });
    await saveRule({ name: 'Bank fees', direction: 'OUT', match: 'ALL', conditions: [{ field: 'description', op: 'contains', value: 'ACCOUNT FEE' }], accountId: 'acc_6010', taxCode: 'EXP', priority: 2, active: true });
    await saveRule({ name: 'Rail travel', direction: 'OUT', match: 'ANY', conditions: [{ field: 'description', op: 'contains', value: 'RAILWAY' }, { field: 'description', op: 'contains', value: 'RAIL' }], accountId: 'acc_6160', taxCode: 'ZP', priority: 3, active: true });
    await saveRule({ name: 'CloudNest direct debit', direction: 'OUT', match: 'ALL', conditions: [{ field: 'description', op: 'contains', value: 'CLOUDNEST' }], accountId: 'acc_6060', taxCode: 'S20P', priority: 4, active: true, contactId: sup('CloudNest Software').id });
    const nextMonth = startOfMonth(addMonths(TODAY, 1));
    await saveRecurring({ kind: 'INV', name: 'Kestrel retainer', contactId: customers[11].id, lines: [{ id: uid('dl_'), itemId: services[8].id, description: 'Monthly design retainer', qty: 1, unitPrice: 120000, accountId: 'acc_4000', taxCode: 'S20' }], amountsAre: 'EXCLUSIVE', currency: 'GBP', everyN: 1, unit: 'MONTH', nextDate: nextMonth, dueDays: 14, approve: true, active: true });
    await saveRecurring({ kind: 'INV', name: 'Lantern website care', contactId: customers[22].id, lines: [{ id: uid('dl_'), itemId: services[11].id, description: 'Website maintenance', qty: 1, unitPrice: 18000, accountId: 'acc_4000', taxCode: 'S20' }], amountsAre: 'EXCLUSIVE', currency: 'GBP', everyN: 1, unit: 'MONTH', nextDate: addDays(nextMonth, 4), dueDays: 30, approve: false, active: true });
    await saveRecurring({ kind: 'BILL', name: 'Studio rent', contactId: sup('Ropewalk Properties').id, lines: [{ id: uid('dl_'), description: 'Studio rent', qty: 1, unitPrice: 210000, accountId: 'acc_6120', taxCode: 'S20P' }], amountsAre: 'EXCLUSIVE', currency: 'GBP', everyN: 1, unit: 'MONTH', nextDate: nextMonth, dueDays: 30, approve: true, active: true });
    const staff = ['Rhiannon Pryce', 'Tomasz Wilk', 'Esme Rutherford'];
    for (let k = 0; k < 24; k++) {
      const p = projects[k % 2];
      await logTime({ projectId: p.id, staff: staff[k % 3], date: addDays(TODAY, -(k + 1)), minutes: between(2, 14) * 30, description: pick(['Concept sketches', 'Client workshop', 'Layout revisions', 'Build and test', 'Copy edits']), billable: k % 5 !== 0, rate: p.hourlyRate });
    }
    // budget for the current financial year from rounded monthly targets
    const months = Array.from({ length: 12 }, () => 0);
    await db.budgets.add({ id: uid('bud_'), name: 'Annual budget', start, lines: [
      { accountId: 'acc_4000', months: months.map((_, i) => 2400000 + i * 50000) },
      { accountId: 'acc_4010', months: months.map(() => 450000) },
      { accountId: 'acc_6120', months: months.map(() => 210000) },
      { accountId: 'acc_6200', months: months.map(() => 1450000) },
      { accountId: 'acc_6000', months: months.map(() => 60000) },
      { accountId: 'acc_6060', months: months.map(() => 24000) },
    ] });
  });

  const s = await getSettings();
  await meta.companies.update(companyId, { name: s.name });
  progress(100, 'Done');
  return companyId;
}
