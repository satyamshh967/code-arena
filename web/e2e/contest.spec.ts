import { expect, type Page, test } from '@playwright/test';
import { inspect, newPage, ORGANISER, signIn, write } from './helpers.ts';

const id = Date.now().toString(36);
const slug = `triple-${id}`;
let organiser: Page;
let student: Page;
let contest = '';

/** Moves the end of the contest, as an organiser could in the form. */
async function endIn(seconds: number) {
  const c = await (await organiser.request.get(`/api/contests/${contest}`)).json();
  const res = await organiser.request.put(`/api/contests/${contest}`, { data: {
    title: c.title, description: c.description, startsAt: c.startsAt, endsAt: new Date(Date.now() + seconds * 1000).toISOString(), freezeMinutes: 0, problems: [slug],
  } });
  expect(res.status()).toBe(204);
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  organiser = await newPage(browser);
  student = await newPage(browser);
  await signIn(organiser, ORGANISER, 'Olu Organiser');
  await signIn(student, `contestant-${id}@example.com`, 'Cam Contestant');
  await organiser.request.post('/api/problems', { data: { slug, title: 'Triple it' } });
  await organiser.request.put(`/api/problems/${slug}`, { data: {
    title: 'Triple it', statement: 'Print three times the number.', timeLimitMs: 1000, memoryLimitMb: 128, referenceLanguage: 'python', referenceSource: 'print(int(input()) * 3)',
    tests: [{ input: '2', expected: '6', sample: true }, { input: '5', expected: '15', sample: false }],
  } });
});

test('an organiser plans a contest with a problem that stays hidden', async () => {
  await organiser.goto(`/problems/${slug}/edit`);
  await organiser.getByRole('button', { name: 'Check only' }).click();
  await expect(organiser.locator('.actions')).toContainText('Accepted');
  await organiser.goto('/contests');
  await organiser.getByRole('link', { name: 'New contest' }).click();
  await organiser.getByLabel('Title').fill(`Winter round ${id}`);
  const now = new Date(); // the field has no seconds, so this is at most a minute ago
  await organiser.getByLabel('Starts').fill(new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  await organiser.getByLabel('Add a problem').fill(slug);
  await organiser.getByRole('button', { name: 'Add', exact: true }).click();
  await organiser.getByRole('button', { name: 'Create contest' }).click();
  await expect(organiser.getByRole('heading', { name: `Winter round ${id}` })).toBeVisible();
  contest = organiser.url().split('/').at(-1)!;
});

test('a student joins, fails a sample for free, and solves the problem', async () => {
  await student.goto(`/problems/${slug}`);
  await expect(student.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await student.goto(`/contests/${contest}`);
  await expect(student.getByText('Triple it')).toHaveCount(0);
  await student.getByRole('button', { name: 'Join the contest' }).click();
  await student.getByRole('link', { name: 'A. Triple it' }).click();
  await write(student, 'Your code', 'print("?")');
  await student.keyboard.press('Control+Enter');
  await expect(student.locator('.result')).toContainText('No penalty for this one');
  await write(student, 'Your code', 'print(6)');
  await student.keyboard.press('Control+Enter');
  await expect(student.locator('.result')).toContainText('on test 2, which is hidden');
  await write(student, 'Your code', 'print(int(input()) * 3)');
  await student.keyboard.press('Control+Enter');
  await expect(student.locator('.result')).toContainText('Accepted');
  await expect(student.locator('.letters')).toContainText('solved');
  await student.getByRole('link', { name: 'Leaderboard' }).click();
  const row = student.getByRole('row').filter({ hasText: 'Cam Contestant' });
  await expect(row.locator('.good')).toContainText('1 wrong');
});

test('an answer reaches everyone while they are coding', async () => {
  await student.goto(`/contests/${contest}`);
  await student.getByLabel('Ask the organisers').fill('Can it be negative?');
  await student.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(student.getByText('No answer yet')).toBeVisible();
  await student.getByRole('link', { name: 'A. Triple it' }).click();
  await organiser.goto(`/contests/${contest}`);
  await organiser.getByLabel('Answer').fill('No, never.');
  await organiser.getByRole('button', { name: 'Send answer' }).click();
  await expect(student.locator('.news')).toContainText('No, never.', { timeout: 15_000 });
  await student.getByRole('button', { name: 'Got it' }).click();
  await expect(student.locator('.news')).toHaveCount(0);
});

test('the code follows a student to another computer, even after a lost connection', async ({ browser }) => {
  await student.context().setOffline(true);
  await write(student, 'Your code', '# written while offline');
  await student.waitForTimeout(3500); // the first save fails
  const saved = student.waitForResponse((r) => r.url().endsWith('/drafts') && r.status() === 204);
  await student.context().setOffline(false);
  await saved;
  // Only the sign-in moves, not what the first browser stored
  const other = await (await browser.newContext({ storageState: { cookies: await student.context().cookies(), origins: [] } })).newPage();
  await other.goto(`/contests/${contest}/problems/A`);
  await expect(other.locator('.cm-content')).toContainText('# written while offline');
  await other.close();
});

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [360, 1366]) {
    test(`contest pages are accessible and fit: ${scheme}, ${width} px`, async () => {
      for (const path of ['/contests', `/contests/${contest}`, `/contests/${contest}/edit`]) await inspect(organiser, path, scheme, width);
      for (const path of [`/contests/${contest}/board`, `/contests/${contest}/problems/A`]) await inspect(student, path, scheme, width);
    });
  }
}

test('the end closes the contest on its own', async () => {
  await student.goto(`/contests/${contest}/problems/A`);
  await endIn(14); // the page asks the server every ten seconds, so it learns the new end in time
  await expect(student.getByText('Contest over')).toBeVisible({ timeout: 30_000 });
  await expect(student.getByText('You cannot submit now')).toBeVisible();
});

test('signing out leaves no contest code on a shared computer', async () => {
  const drafts = () => student.evaluate(() => Object.keys(localStorage).filter((k) => /^draft:\d+:\d+:.*python$/.test(k)).length);
  expect(await drafts()).toBe(1);
  await student.getByRole('button', { name: 'Sign out' }).click();
  await expect(student.getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await drafts()).toBe(0);
});
