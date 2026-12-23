import { expect, test } from '@playwright/test';
import { enter, watchErrors } from './helpers';

test('works on a phone-sized screen', async ({ page }) => {
  const errors = watchErrors(page);
  await enter(page, 'Bookkeeper');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('link', { name: 'Invoices' }).click();
  await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
  await page.goto('./#/bank/acc_1000');
  await expect(page.getByTestId('reconcile-row').first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Business Current Account' })).toBeVisible();
  expect(errors).toEqual([]);
});
