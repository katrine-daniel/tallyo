import { expect, type Page } from '@playwright/test';

/** Collect console errors and uncaught page errors for the whole test. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Open the app, wait for the demo company to seed, and enter with a role. */
export async function enter(page: Page, role: 'Owner' | 'Accountant' | 'Bookkeeper' | 'Sales' | 'Read-only' = 'Owner') {
  await page.goto('./');
  await page.getByRole('button', { name: new RegExp(`Enter as ${role}`) }).click({ timeout: 90_000 });
  await expect(page.getByText(/profit this year/i)).toBeVisible();
}
