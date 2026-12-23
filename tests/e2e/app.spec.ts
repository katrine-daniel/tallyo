import { expect, test, type Page } from '@playwright/test';
import { enter, watchErrors } from './helpers';

test.describe.configure({ mode: 'serial' });

let page: Page;
let errors: string[];

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  errors = watchErrors(page);
  await enter(page, 'Owner');
});

test.afterAll(async () => {
  await page.close();
});

test('loads the dashboard with demo data and no console errors', async () => {
  await expect(page.getByRole('heading', { name: /good (morning|afternoon|evening)/i })).toBeVisible();
  await expect(page.getByRole('main').getByText(/Harbourlight Studio Ltd/).first()).toBeVisible();
  await expect(page.getByRole('main').getByText(/demo feed/i).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('deep links survive a full page reload (no 404)', async () => {
  await page.goto('./#/reports/trial-balance');
  await expect(page.getByRole('heading', { name: 'Trial balance' })).toBeVisible();
  // A full reload of a deep link must be served by the static host (HashRouter keeps routes client-side).
  const res = await page.reload();
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Trial balance' })).toBeVisible();
  await expect(page.getByTestId('report-check').first()).toHaveAttribute('data-ok', '1');
});

test('every integrity check on the reports passes', async () => {
  for (const r of ['trial-balance', 'balance-sheet?compare=period&count=3', 'aged-receivables', 'aged-payables', 'cash-flow']) {
    await page.goto(`./#/reports/${r}`);
    const checks = page.getByTestId('report-check');
    await expect(checks.first()).toBeVisible();
    for (const c of await checks.all()) await expect(c, `${r}: ${await c.textContent()}`).toHaveAttribute('data-ok', '1');
  }
});

test('create an invoice, approve it and record a part payment', async () => {
  await page.goto('./#/docs/INV/new');
  await page.getByLabel('Customer *').selectOption({ label: 'Ashcombe Estate Agents' });
  await page.getByLabel('Line 1 item').selectOption({ label: 'LOGO · Logo design' });
  await page.getByLabel('Line 1 quantity').fill('2');
  await page.getByRole('button', { name: 'Save & approve' }).click();
  await expect(page.getByRole('heading', { name: /Invoice INV-\d+/ })).toBeVisible();
  const due = page.getByTestId('amount-due');
  const total = (await due.textContent()) ?? '';
  expect(total).toContain('£4,320.00'); // 2 x £1,800 + 20% VAT

  await page.getByRole('button', { name: 'Record payment' }).first().click();
  await page.getByLabel('Payment amount').fill('1000');
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(due).toContainText('£3,320.00');

  await page.getByRole('button', { name: 'Record payment' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('main').getByText('Paid', { exact: true }).first()).toBeVisible();
});

test('download an invoice PDF', async () => {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /download pdf/i }).click();
  expect((await download).suggestedFilename()).toMatch(/INV-\d+\.pdf$/);
});

test('reconcile a statement line, then undo it', async () => {
  await page.goto('./#/bank/acc_1000');
  const rows = page.getByTestId('reconcile-row');
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  const withOk = rows.filter({ has: page.getByRole('button', { name: 'OK', exact: true }) }).first();
  await withOk.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(rows).toHaveCount(before - 1);

  await page.getByRole('tab', { name: /statement lines/i }).click();
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Reconciliation undone')).toBeVisible();
  await page.getByRole('tab', { name: /reconcile/i }).click();
  await expect(rows).toHaveCount(before);
});

test('beginner mode hides advanced menus without changing data', async () => {
  await page.goto('./#/dashboard');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Manual journals' })).toBeVisible();
  const cash = await page.getByText(/cash in bank/i).locator('..').textContent();
  await nav.getByRole('button', { name: 'Beginner' }).click();
  await expect(nav.getByRole('link', { name: 'Manual journals' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Invoices' })).toBeVisible();
  expect(await page.getByText(/cash in bank/i).locator('..').textContent()).toBe(cash);
  await nav.getByRole('button', { name: 'Professional' }).click();
  await expect(nav.getByRole('link', { name: 'Manual journals' })).toBeVisible();
});

test('a manual journal must balance before it can be posted', async () => {
  await page.goto('./#/journals/new');
  await page.getByLabel('Narration *').fill('Accrue December electricity');
  await page.getByLabel('Line 1 account').selectOption('acc_6070');
  await page.getByLabel('Line 1 debit').fill('250');
  await page.getByLabel('Line 2 account').selectOption('acc_2300');
  await page.getByLabel('Line 2 credit').fill('200');
  await expect(page.getByText(/out of balance by £50.00/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Post journal' })).toBeDisabled();
  await page.getByLabel('Line 2 credit').fill('250');
  await page.getByRole('button', { name: 'Post journal' }).click();
  await expect(page.getByRole('heading', { name: /Journal J\d+/ })).toBeVisible();
});

test('no console errors across the session', async () => {
  expect(errors).toEqual([]);
});
