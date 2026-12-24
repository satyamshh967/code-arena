import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page } from '@playwright/test';

const MAILBOX = process.env.MAILBOX_URL ?? 'http://localhost:8025';
export const ORGANISER = process.env.ORGANISER_EMAIL ?? 'setter@example.com';

export async function signIn(page: Page, email: string, name: string) {
  await page.goto('/signin');
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  let code = '';
  await expect(async () => {
    const res = await fetch(`${MAILBOX}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    code = ((await res.json()) as { messages: { Subject: string }[] }).messages[0]!.Subject.slice(0, 8);
  }).toPass();
  await page.getByLabel('Code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const naming = page.getByRole('heading', { name: 'What should we call you?' });
  await expect(naming.or(page.getByRole('heading', { name: 'Problems' }))).toBeVisible();
  if (await naming.isVisible()) {
    await page.getByLabel('Name').fill(name);
    await page.getByRole('button', { name: 'Save' }).click();
  }
  await expect(page.getByRole('link', { name })).toBeVisible();
}
export async function write(page: Page, label: string, code: string) {
  await page.getByRole('textbox', { name: label }).fill(code);
}
export const newPage = async (browser: Browser) => (await browser.newContext()).newPage();


/** Fails when a page has a known accessibility problem or is wider than the screen. `SHOTS` keeps a picture. */
export async function inspect(page: Page, path: string, scheme: 'light' | 'dark', width: number) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width, height: 760 });
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('.skeleton')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${path} ${v.id}: ${v.nodes[0]!.html}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} is too wide`).toBeLessThanOrEqual(width);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${path.replaceAll(/\W+/g, '_')}-${scheme}-${width}.png` });
}
