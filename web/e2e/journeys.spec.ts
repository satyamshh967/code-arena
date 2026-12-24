import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page, test } from '@playwright/test';

const MAILBOX = process.env.MAILBOX_URL ?? 'http://localhost:8025';
const ORGANISER = process.env.ORGANISER_EMAIL ?? 'setter@example.com';
const id = Date.now().toString(36);
let organiser: Page;
let student: Page;

async function signIn(page: Page, email: string, name: string) {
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
async function write(page: Page, label: string, code: string) {
  await page.getByRole('textbox', { name: label }).fill(code);
}
const newPage = async (browser: Browser) => (await browser.newContext()).newPage();

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  organiser = await newPage(browser);
  student = await newPage(browser);
  await signIn(organiser, ORGANISER, 'Olu Organiser');
  await signIn(student, `student-${id}@example.com`, 'Sam Student');
});

test('a problem is published only when its reference solution is right', async () => {
  const page = organiser;
  await page.goto('/');
  await page.getByLabel('New problem').fill(`Double it ${id}`);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page).toHaveURL(`/problems/double-it-${id}/edit`);

  await page.getByLabel('Text, written in Markdown').fill('Print **twice** the number.\n\n<script>window.hacked = 1</script>');
  await expect(page.locator('.preview strong')).toHaveText('twice');
  for (const [input, output] of [['2', '4'], ['21', '42']] as const) {
    await page.getByRole('button', { name: 'Add a test' }).click();
    await page.getByLabel('Input').last().fill(input);
    await page.getByLabel('Expected output').last().fill(output);
  }
  await write(page, 'Reference solution', 'print(4)');
  await page.getByRole('button', { name: 'Check and publish' }).click();
  await expect(page.getByText('Wrong answer')).toBeVisible();
  await expect(page.getByText('on test 2')).toBeVisible();

  await write(page, 'Reference solution', 'print(int(input()) * 2)');
  await page.getByRole('button', { name: 'Check and publish' }).click();
  await expect(page.getByText('This problem is published')).toBeVisible();
});

test('a student sees why a sample failed, then solves the problem', async () => {
  const page = student;
  await page.goto('/');
  await page.getByRole('link', { name: `Double it ${id}` }).click();
  await expect(page.locator('.statement')).toContainText('Print twice the number');
  await expect(page.locator('.statement')).not.toContainText('42'); // the hidden test
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false);

  await write(page, 'Your code', 'print("no idea")');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.result')).toContainText('Wrong answer');
  await expect(page.locator('.result')).toContainText('on sample 1');
  await expect(page.locator('.compare')).toContainText('no idea');

  await write(page, 'Your code', 'print(4)');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.result')).toContainText('on test 2, which is hidden');

  await write(page, 'Your code', 'print(int(input()) * 2)');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.result')).toContainText('Accepted');
  await page.getByRole('button', { name: 'Submissions' }).click();
  await expect(page.locator('.statement .list li')).toHaveCount(3);
  await page.goto('/');
  await expect(page.getByRole('listitem').filter({ hasText: `Double it ${id}` })).toContainText('Solved');
});

test('a lost connection and a reload lose nothing and submit nothing twice', async () => {
  const page = student;
  await page.goto('/problems/sum');
  await write(page, 'Your code', 'a, b = map(int, input().split())\nprint(a + b)');
  await page.context().setOffline(true);
  await expect(page.getByText('You are offline')).toBeVisible();
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.result')).toContainText('We cannot reach the server');
  await page.context().setOffline(false);

  // The request arrives, but its answer is lost. Trying again must find the same submission.
  await page.route('**/api/submissions', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.result')).toContainText('We cannot reach the server');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('print(a + b)');
  await page.getByRole('button', { name: 'Submissions' }).click();
  await expect(page.locator('.statement .list')).toContainText('Accepted');
  await expect(page.locator('.statement .list li')).toHaveCount(1);
});

test('an organiser gives someone the setter role', async () => {
  await student.goto('/people');
  await expect(student.getByRole('heading', { name: 'This did not load' })).toBeVisible();
  await organiser.goto('/people');
  await organiser.getByLabel('Find by name or email').fill(`student-${id}`);
  await organiser.getByLabel('Role of Sam Student').selectOption('setter');
  await expect(organiser.getByText('Sam Student is now a setter.')).toBeVisible();
  await student.goto('/');
  await expect(student.getByLabel('New problem')).toBeVisible();
});

test('the panels can be resized with the keyboard', async () => {
  await student.goto('/problems/sum');
  const split = student.getByRole('separator');
  const before = Number(await split.getAttribute('aria-valuenow'));
  await split.press('ArrowRight');
  await expect(split).toHaveAttribute('aria-valuenow', String(before + 5));
});

test('someone who is not signed in keeps their code and comes back to it', async ({ page }) => {
  await page.goto('/problems/sum');
  await write(page, 'Your code', 'print("mine")');
  await page.getByRole('link', { name: 'Sign in to submit' }).click();
  await expect(page).toHaveURL('/signin?next=/problems/sum');
  await page.goBack();
  await expect(page.locator('.cm-content')).toContainText('print("mine")');
});

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [360, 1366]) {
    test(`every page is accessible and fits: ${scheme}, ${width} px`, async () => {
      for (const [page, paths] of [
        [organiser, ['/', '/people', '/problems/sum', `/problems/double-it-${id}/edit`, '/nowhere']],
      ] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 760 });
        for (const path of paths) {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await expect(page.locator('.skeleton')).toHaveCount(0);
          const { violations } = await new AxeBuilder({ page }).analyze();
          expect(violations.map((v) => `${path} ${v.id}: ${v.nodes[0]!.html}`)).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} is too wide`).toBeLessThanOrEqual(width);
          if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${path.replaceAll(/\W+/g, '_')}-${scheme}-${width}.png` });
        }
      }
    });
  }
}
