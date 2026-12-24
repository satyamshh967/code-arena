import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { migrate } from '../src/db.ts';

// A database of its own, so running the tests can never empty a real one
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const name = `test_${randomUUID().replaceAll('-', '')}`;
let db: pg.Pool;
let base: string;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;

const auth = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
const J = 'j'.repeat(32);
const sum = { problem: 'sum', language: 'python', source: 'print(1)' };

const post = (path: string, token: string, body: unknown) =>
  fetch(base + path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
let student = ''; // a session cookie
const as = (cookie: string, method: string, path: string, body?: unknown, headers = {}) =>
  fetch(base + path, { method, redirect: 'manual', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), ...headers }, body: body === undefined ? null : JSON.stringify(body) });
const submit = (body: unknown = sum, key: string = randomUUID(), who = student) =>
  as(who, 'POST', '/api/submissions', body, { 'Idempotency-Key': key });
const mails: { to: string; code: string }[] = [];
const sessionOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('session='))!.split(';')[0]!;
/** Signs in with an emailed code, as a person would. */
async function signIn(email: string, role?: string) {
  const { id } = (await (await as('', 'POST', '/api/auth/email', { email })).json()) as any;
  const res = await as('', 'POST', '/api/auth/email/verify', { id, code: mails.at(-1)!.code });
  assert.equal(res.status, 204);
  if (role) await db.query('UPDATE users SET role = $2 WHERE email = $1', [email, role]);
  return sessionOf(res);
}
const codeOf = async (res: Response) => ((await res.json()) as any).error.code;
const claim = async () => {
  const res = await post('/api/judge/claims', J, {});
  return res.status === 204 ? null : ((await res.json()) as any);
};
const accepted = (attempt: number) => ({ attempt, verdict: 'accepted', failedTest: null, cpuMs: 5, memoryKb: 900, message: '' });
const finish = (id: string, body: unknown) => post(`/api/judge/jobs/${id}/result`, J, body);
const expireLeases = () => db.query(`UPDATE judgings SET lease_until = now() - interval '1 second' WHERE status = 'running'`);
const read = async (id: string) => (await (await as(student, 'GET', `/api/submissions/${id}`)).json()) as any;
const count = async (table: string) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

// Answers like GitHub. The tests change `profile` to sign in as someone else.
const profile = { id: 7, login: 'octo', name: 'Octo Cat' as string | null, emails: [] as object[] };
const github = createServer((req, res) => {
  const answer = { '/login/oauth/access_token': { access_token: 't' }, '/user': profile, '/user/emails': profile.emails }[req.url!];
  res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer ?? {}));
});
async function githubSignIn(state?: string) {
  const start = await as('', 'GET', '/api/auth/github');
  const cookie = start.headers.getSetCookie()[0]!.split(';')[0]!;
  const real = new URL(start.headers.get('location')!).searchParams.get('state')!;
  return as(cookie, 'GET', `/api/auth/github/callback?code=c&state=${state ?? real}`);
}

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = name;
  db = new pg.Pool({ connectionString: url.href });
  await Promise.all([migrate(db), migrate(db)]); // two servers starting at once
  github.listen(0);
  const githubUrl = `http://localhost:${(github.address() as AddressInfo).port}`;
  server = createApp(db, {
    judgeToken: J, leaseSeconds: 30, publicUrl: 'http://arena.test', organiserEmail: 'boss@college.test',
    sendMail: async (to, subject) => {
      if (to.startsWith('broken')) throw new Error('no such mailbox');
      mails.push({ to, code: subject.slice(0, 8) });
    },
    github: { clientId: 'id', clientSecret: 'secret', url: githubUrl, apiUrl: githubUrl },
  }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  github.close();
  await db.end();
  // The pool does not wait until its connections are really closed
  while ((await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [name])).rowCount) await sleep(20);
  await admin.query(`DROP DATABASE ${name}`);
  await admin.end();
});
beforeEach(async () => {
  await db.query('TRUNCATE problems, submissions, users, login_codes, contests CASCADE');
  student = await signIn(`${randomUUID()}@college.test`); // new each time, because sign-in is rate limited
  await db.query(`WITH p AS (INSERT INTO problems (slug, published, time_limit_ms, memory_limit_mb) VALUES ('sum', true, 1000, 128) RETURNING id)
                  INSERT INTO problem_tests SELECT id, n, n || ' 1', (n + 1)::text FROM p, generate_series(1, 12) n`);
});

test('a submission is queued, judged and shown', async () => {
  const res = await submit();
  assert.equal(res.status, 202);
  const { id } = (await res.json()) as { id: string };
  assert.equal((await read(id)).status, 'queued');

  const job = await claim();
  assert.equal(job.source, sum.source);
  assert.deepEqual(job.tests.map((t: any) => t.expected), Array.from({ length: 12 }, (_, i) => String(i + 2)));
  assert.equal((await finish(job.id, accepted(job.attempt))).status, 204);

  const shown = await read(id);
  assert.equal(shown.verdict, 'accepted');
  assert.equal(shown.cpuMs, 5);
  assert.ok(!('tests' in shown) && !('source' in shown));
});

test('sending the same submission 20 times at once saves it once', async () => {
  const key = randomUUID();
  const all = await Promise.all(Array.from({ length: 20 }, () => submit(sum, key)));
  assert.deepEqual(new Set(all.map((r) => r.status)), new Set([202]));
  assert.equal(new Set(await Promise.all(all.map(async (r) => ((await r.json()) as any).id))).size, 1);
  assert.equal(await count('submissions'), 1);
  assert.equal(await count('judgings'), 1);
});

test('a key cannot be reused for different code', async () => {
  const key = randomUUID();
  await submit(sum, key);
  const res = await submit({ ...sum, source: 'print(2)' }, key);
  assert.equal(res.status, 422);
  assert.equal(((await res.json()) as any).error.code, 'IDEMPOTENCY_KEY_REUSED');
});

test('many judges never take the same job', async () => {
  await db.query(`WITH s AS (INSERT INTO submissions (idempotency_key, problem_id, language, source)
                    SELECT gen_random_uuid(), id, 'python', 'x' FROM problems, generate_series(1, 40) RETURNING id)
                  INSERT INTO judgings (submission_id) SELECT id FROM s`);
  const jobs = (await Promise.all(Array.from({ length: 60 }, claim))).filter(Boolean);
  // A claim may find nothing while others hold the rows, so collect the rest one by one
  for (let j = await claim(); j; j = await claim()) jobs.push(j);
  assert.equal(jobs.length, 40);
  assert.equal(new Set(jobs.map((j) => j.id)).size, 40);
});

test('jobs are taken in order, and people see how many are ahead', async () => {
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(((await (await submit()).json()) as any).id);
  assert.equal((await read(ids[2])).ahead, 2);
  const first = await claim();
  await finish(first.id, accepted(1));
  assert.equal((await read(ids[0])).verdict, 'accepted');
  assert.equal((await read(ids[2])).ahead, 1);
});

test('when a judge dies, another takes over and the late verdict is refused', async () => {
  const { id } = (await (await submit()).json()) as any;
  const dead = await claim();
  assert.equal(await claim(), null);
  await expireLeases();
  const next = await claim();
  assert.equal(next.id, dead.id);
  assert.equal(next.attempt, 2);

  const late = { ...accepted(dead.attempt), verdict: 'wrong_answer', failedTest: 1 };
  assert.equal((await finish(dead.id, late)).status, 409);
  assert.equal((await post(`/api/judge/jobs/${dead.id}/lease`, J, { attempt: 1 })).status, 409);
  assert.equal((await finish(next.id, accepted(2))).status, 204);
  assert.equal((await finish(dead.id, late)).status, 409);
  assert.equal((await read(id)).verdict, 'accepted');
});

test('repeating a report is fine, changing it is not', async () => {
  await submit();
  const job = await claim();
  await finish(job.id, accepted(1));
  assert.equal((await finish(job.id, accepted(1))).status, 204);
  assert.equal((await finish(job.id, { ...accepted(1), verdict: 'time_limit' })).status, 409);
});

test('renewing keeps the job', async () => {
  await submit();
  const job = await claim();
  await expireLeases();
  assert.equal((await post(`/api/judge/jobs/${job.id}/lease`, J, { attempt: 1 })).status, 204);
  assert.equal(await claim(), null);
});

test('a job that keeps killing judges stops after three attempts', async () => {
  const { id } = (await (await submit()).json()) as any;
  for (let i = 1; i <= 3; i++) {
    assert.equal((await claim()).attempt, i);
    await expireLeases();
  }
  assert.equal(await claim(), null);
  assert.equal((await read(id)).verdict, 'judge_error');
});

test('bad requests are refused', async () => {
  for (const [body, status] of [
    [{ ...sum, language: 'ruby' }, 422], [{ ...sum, source: '' }, 422], [{ ...sum, source: 'x'.repeat(65537) }, 422],
    [{ ...sum, source: 'a\0b' }, 422], [{ ...sum, extra: 1 }, 422], [{ ...sum, problem: 'none' }, 404],
    [{ ...sum, source: 'x'.repeat(400_000) }, 413],
  ] as const) {
    const res = await submit(body);
    assert.equal(res.status, status);
    assert.ok(((await res.json()) as any).error.code);
  }
  assert.equal((await submit(sum, 'not-a-uuid')).status, 422);
  assert.equal((await as(student, 'GET', '/api/submissions/1%20or%201')).status, 422);
  assert.equal((await as(student, 'GET', '/api/submissions/999')).status, 404);
  assert.equal(await count('submissions'), 0);
});

test('judges and people cannot use each other\'s doors', async () => {
  assert.equal((await post('/api/submissions', J, sum)).status, 401);
  assert.equal((await as(student, 'POST', '/api/judge/claims', {})).status, 401);
  assert.equal((await fetch(`${base}/api/submissions/1`)).status, 401);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test('an emailed code works once, for five tries and for its own request', async () => {
  const ask = async (email: string) => ((await (await as('', 'POST', '/api/auth/email', { email })).json()) as any).id as string;
  const verify = (id: string, code: string) => as('', 'POST', '/api/auth/email/verify', { id, code });
  const id = await ask(' Asha@College.test ');
  const { to, code } = mails.at(-1)!;
  assert.equal(to, 'asha@college.test');
  const wrong = code === '00000000' ? '00000001' : '00000000';
  assert.equal(await codeOf(await verify(id, wrong)), 'WRONG_CODE');
  assert.equal((await verify(randomUUID(), code)).status, 422);

  const both = await Promise.all([verify(id, code), verify(id, code)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [204, 422]);
  const res = both.find((r) => r.status === 204)!;
  assert.match(res.headers.getSetCookie().join(), /HttpOnly.*SameSite=Lax/);
  const { user } = (await (await as(sessionOf(res), 'GET', '/api/me')).json()) as any;
  assert.deepEqual([user.email, user.role, user.name], ['asha@college.test', 'student', null]);

  const second = await ask('asha@college.test');
  const right = mails.at(-1)!.code;
  for (let i = 0; i < 5; i++) await verify(second, right === '00000000' ? '00000001' : '00000000');
  assert.equal((await verify(second, right)).status, 422);

  const old = await ask('asha@college.test');
  await db.query(`UPDATE login_codes SET expires_at = now() - interval '1 second'`);
  assert.equal((await verify(old, mails.at(-1)!.code)).status, 422);
});

test('asking for many codes is stopped, and a mail failure is reported', async () => {
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await as('', 'POST', '/api/auth/email', { email: 'many@college.test' })).status);
  assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429]);
  assert.equal((await as('', 'POST', '/api/auth/email', { email: 'broken@college.test' })).status, 502);
  assert.equal((await as('', 'POST', '/api/auth/email', { email: 'a@b.test\nBcc: x@y.test' })).status, 422);
});

test('signing out ends the session, and only a hash of it was stored', async () => {
  const token = student.split('=')[1]!;
  const { rows } = await db.query('SELECT token_hash FROM sessions');
  assert.ok(rows.every((r) => !r.token_hash.includes(token)));
  assert.equal((await as(student, 'POST', '/api/auth/signout')).status, 204);
  assert.equal(((await (await as(student, 'GET', '/api/me')).json()) as any).user, null);
  assert.equal((await submit()).status, 401);
});

test('an expired session is refused', async () => {
  await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
  assert.equal((await submit()).status, 401);
});

test('GitHub sign-in joins the account with the same verified address', async () => {
  const email = `${randomUUID()}@college.test`;
  await signIn(email);
  Object.assign(profile, { id: 7, emails: [{ email: 'x@y.test', primary: false, verified: true }, { email, primary: true, verified: true }] });
  const res = await githubSignIn();
  assert.equal(res.headers.get('location'), 'http://arena.test/');
  const me = async (r: Response) => ((await (await as(sessionOf(r), 'GET', '/api/me')).json()) as any).user;
  const first = await me(res);
  assert.deepEqual([first.email, first.name], [email, 'Octo Cat']);

  // The same GitHub account with a new address is still the same person
  profile.emails = [{ email: 'moved@college.test', primary: true, verified: true }];
  assert.equal((await me(await githubSignIn())).id, first.id);
});

test('GitHub sign-in refuses an unverified address and a wrong state', async () => {
  Object.assign(profile, { id: 8, emails: [{ email: 'boss@college.test', primary: true, verified: false }] });
  for (const res of [await githubSignIn(), await githubSignIn('forged')]) {
    assert.equal(res.headers.get('location'), 'http://arena.test/signin?error=github');
    assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith('session=')));
  }
});

test('people choose a name', async () => {
  assert.equal((await as(student, 'PATCH', '/api/me', { name: '  Asha R ' })).status, 204);
  assert.equal(((await (await as(student, 'GET', '/api/me')).json()) as any).user.name, 'Asha R');
  for (const body of [{ name: ' ' }, { name: 'x'.repeat(51) }, { name: 'a\u202eb' }, { name: 'a', role: 'organiser' }]) {
    assert.equal((await as(student, 'PATCH', '/api/me', body)).status, 422);
  }
});

test('only an organiser gives roles, and not to themselves', async () => {
  const boss = await signIn('boss@college.test');
  const { users, total } = (await (await as(boss, 'GET', '/api/users')).json()) as any;
  assert.equal(total, 2);
  const [other, self] = users;
  assert.equal(self.role, 'organiser');
  assert.equal((await as(student, 'GET', '/api/users')).status, 403);
  assert.equal((await as(student, 'PATCH', `/api/users/${other.id}`, { role: 'organiser' })).status, 403);
  assert.equal((await as(boss, 'PATCH', `/api/users/${self.id}`, { role: 'student' })).status, 409);
  assert.equal((await as(boss, 'PATCH', `/api/users/${other.id}`, { role: 'setter' })).status, 204);
  assert.equal((await as(student, 'POST', '/api/problems', { slug: 'mine', title: 'Mine' })).status, 201);
});

test('people cannot see or continue each other\'s submissions', async () => {
  const key = randomUUID();
  const { id } = (await (await submit(sum, key)).json()) as any;
  const other = await signIn(`${randomUUID()}@college.test`);
  assert.equal((await as(other, 'GET', `/api/submissions/${id}`)).status, 404);
  assert.deepEqual(await (await as(other, 'GET', '/api/submissions?problem=sum')).json(), { submissions: [] });
  // The same key from someone else is a different submission
  assert.notEqual(((await (await submit(sum, key, other)).json()) as any).id, id);
  const mine = (await (await as(student, 'GET', '/api/submissions?problem=sum')).json()) as any;
  assert.deepEqual(mine.submissions.map((s: any) => s.id), [id]);
  assert.deepEqual(((await (await as(student, 'GET', `/api/submissions?problem=sum&before=${id}`)).json()) as any).submissions, []);
});

test('one person cannot flood the queue', async () => {
  const key = randomUUID();
  const statuses = [(await submit(sum, key)).status];
  for (let i = 0; i < 3; i++) statuses.push((await submit()).status);
  assert.deepEqual(statuses, [202, 202, 202, 429]);
  assert.equal((await submit(sum, key)).status, 202); // a retry is not a new submission
  await finish((await claim()).id, accepted(1));
  assert.equal((await submit()).status, 202);
  const more = await Promise.all(Array.from({ length: 15 }, async () => (await submit(sum, key)).status));
  assert.equal(more.filter((s) => s === 429).length, 1); // the 21st request in a minute
});

test('a compressed body and a body on a GET are not unpacked', async () => {
  const bomb = gzipSync(JSON.stringify({ email: 'x'.repeat(4_000_000) }));
  const send = (method: string, path: string) => new Promise<number>((resolve, reject) => {
    request(base + path, { method, headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': bomb.length } },
      (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end(bomb);
  });
  assert.equal(await send('POST', '/api/auth/email'), 415);
  assert.equal(await send('GET', '/api/problems'), 200);
});

test('requests from other websites are refused', async () => {
  const from = (Origin: string) => as(student, 'POST', '/api/submissions', sum, { Origin, 'Idempotency-Key': randomUUID() });
  assert.equal((await from('http://evil.test')).status, 403);
  assert.equal((await from('null')).status, 403);
  assert.equal((await from('http://arena.test')).status, 202);
});

const draft = {
  title: 'Double', statement: 'Print **twice** the number.', timeLimitMs: 1000, memoryLimitMb: 128,
  tests: [{ input: 'HIDDEN-IN', expected: 'HIDDEN-OUT', sample: false }, { input: '2', expected: '4', sample: true }],
  referenceLanguage: 'python', referenceSource: 'REFERENCE',
};

test('a problem is published only after its reference solution passes the current tests', async () => {
  const setter = await signIn(`${randomUUID()}@college.test`, 'setter');
  const go = async (action: string) => as(setter, 'POST', `/api/problems/double/${action}`);
  const judge = async (verdict: string) => {
    const job = await claim();
    assert.equal((await finish(job.id, { ...accepted(1), verdict })).status, 204);
    return job;
  };
  assert.equal((await as(setter, 'POST', '/api/problems', { slug: 'double', title: 'Double' })).status, 201);
  assert.equal((await as(setter, 'POST', '/api/problems', { slug: 'double', title: 'Again' })).status, 409);
  assert.equal(await codeOf(await go('check')), 'INCOMPLETE');
  assert.equal((await as(setter, 'PUT', '/api/problems/double', draft)).status, 204);
  assert.equal(await codeOf(await go('publish')), 'NOT_CHECKED');

  const checks = await Promise.all([go('check'), go('check')]); // a double click
  assert.equal(new Set(await Promise.all(checks.map(async (r) => ((await r.json()) as any).id))).size, 1);
  assert.equal(await codeOf(await go('publish')), 'NOT_CHECKED');
  const job = await judge('wrong_answer');
  assert.equal(job.source, 'REFERENCE');
  assert.deepEqual([job.samples, job.tests[0].input], [1, '2']); // samples first
  assert.equal(await codeOf(await go('publish')), 'NOT_CHECKED');

  await go('check');
  await judge('accepted');
  await as(setter, 'PUT', '/api/problems/double', { ...draft, title: 'Changed after the check' });
  assert.equal(await codeOf(await go('publish')), 'NOT_CHECKED');

  await go('check');
  await judge('accepted');
  assert.equal((await submit({ ...sum, problem: 'double' })).status, 404);
  assert.equal((await go('publish')).status, 204);
  assert.equal((await submit({ ...sum, problem: 'double' })).status, 202);
  assert.equal(await codeOf(await as(setter, 'PUT', '/api/problems/double', draft)), 'PUBLISHED');
  assert.equal((await go('unpublish')).status, 204);
  assert.equal((await as(setter, 'PUT', '/api/problems/double', draft)).status, 204);
});

test('hidden tests and the reference solution never leave the editor', async () => {
  const setter = await signIn(`${randomUUID()}@college.test`, 'setter');
  const rival = await signIn(`${randomUUID()}@college.test`, 'setter');
  await as(setter, 'POST', '/api/problems', { slug: 'double', title: 'Double' });
  await as(setter, 'PUT', '/api/problems/double', draft);
  for (const who of ['', student, rival]) {
    assert.equal((await as(who, 'GET', '/api/problems/double')).status, 404); // a draft
    assert.ok(!(await (await as(who, 'GET', '/api/problems')).text()).includes('double'));
    assert.ok([401, 403, 404].includes((await as(who, 'PUT', '/api/problems/double', draft)).status));
  }
  await db.query(`UPDATE problems SET published = true WHERE slug = 'double'`);
  for (const who of ['', student, rival, setter]) {
    const body = await (await as(who, 'GET', '/api/problems/double')).text();
    assert.ok(body.includes('Print **twice**') && !/HIDDEN|REFERENCE/.test(body));
    assert.deepEqual(JSON.parse(body).samples, [{ input: '2', expected: '4' }]);
  }
  for (const who of ['', student, rival]) {
    for (const [method, path] of [['GET', 'source'], ['POST', 'check'], ['POST', 'publish'], ['POST', 'unpublish']] as const) {
      const res = await as(who, method, `/api/problems/double/${path}`);
      assert.ok([401, 403, 404].includes(res.status), `${method} ${path} answered ${res.status}`);
      assert.ok(!/HIDDEN|REFERENCE/.test(await res.text()));
    }
  }
  assert.equal(((await (await as(setter, 'GET', '/api/problems/double/source')).json()) as any).tests.length, 2);
  const boss = await signIn('boss@college.test');
  assert.equal((await as(boss, 'GET', '/api/problems/double/source')).status, 200);

  // Both people who may edit can follow the check, whoever started it
  await as(boss, 'POST', '/api/problems/double/unpublish');
  const { id } = (await (await as(boss, 'POST', '/api/problems/double/check')).json()) as any;
  for (const [who, status] of [[boss, 200], [setter, 200], [rival, 404], [student, 404]] as const) {
    assert.equal((await as(who, 'GET', `/api/submissions/${id}`)).status, status);
  }
});

test('someone who loses the setter role loses their drafts too', async () => {
  const setter = await signIn(`${randomUUID()}@college.test`, 'setter');
  await as(setter, 'POST', '/api/problems', { slug: 'double', title: 'Double' });
  await db.query(`UPDATE users SET role = 'student'`);
  assert.equal((await as(setter, 'GET', '/api/problems/double')).status, 404);
  assert.equal((await as(setter, 'GET', '/api/problems/double/source')).status, 403);
});

test('the list shows what someone has solved', async () => {
  await submit();
  const job = await claim();
  await finish(job.id, accepted(1));
  const list = async (who: string) => ((await (await as(who, 'GET', '/api/problems')).json()) as any).problems;
  assert.equal((await list(student))[0].solved, true);
  assert.equal((await list(''))[0].solved, false);
});

const HOUR = 3_600_000;
const contestBody = (change = {}) => ({
  title: 'Winter round', description: 'Be kind.', startsAt: new Date(Date.now() + HOUR).toISOString(),
  endsAt: new Date(Date.now() + 2 * HOUR).toISOString(), freezeMinutes: 0, problems: ['hidden'], ...change,
});
/** Moves a contest in time, as if we had waited. */
const shift = (id: string, starts: number, ends: number) =>
  db.query(`UPDATE contests SET starts_at = now() + $2 * interval '1 minute', ends_at = now() + $3 * interval '1 minute' WHERE id = $1`, [id, starts, ends]);
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
/** An organiser, a student who joined, and a contest that starts in an hour with one unpublished problem: a sample and a hidden test. */
async function contest(change = {}) {
  const boss = await signIn(`${randomUUID()}@college.test`, 'organiser');
  await db.query(`WITH p AS (INSERT INTO problems (slug, title, statement, time_limit_ms, memory_limit_mb, reference_source) VALUES ('hidden', 'Secret title', 'SECRET TEXT', 1000, 128, 'ref') RETURNING id),
                  s AS (INSERT INTO submissions (idempotency_key, problem_id, language, source) SELECT gen_random_uuid(), id, 'python', 'ref' FROM p RETURNING id),
                  j AS (INSERT INTO judgings (submission_id, status, verdict) SELECT id, 'done', 'accepted' FROM s)
                  INSERT INTO problem_tests SELECT id, n, n::text, n::text, n = 1 FROM p, generate_series(1, 2) n`);
  await db.query(`UPDATE problems SET check_id = (SELECT id FROM submissions WHERE source = 'ref') WHERE slug = 'hidden'`);
  const res = await as(boss, 'POST', '/api/contests', contestBody(change));
  assert.equal(res.status, 201);
  const { id } = await json(res);
  await as(student, 'PATCH', '/api/me', { name: 'Asha' });
  assert.equal((await as(student, 'POST', `/api/contests/${id}/register`)).status, 204);
  return { boss, id: id as string, url: `/api/contests/${id}`, entry: { problem: 'hidden', language: 'python', source: 'print(1)', contest: id as string } };
}
const judge = async (verdict: string, failedTest: number | null = null) => {
  const job = await claim();
  assert.equal((await finish(job.id, { ...accepted(job.attempt), verdict, failedTest })).status, 204);
  return job;
};

test('nothing about the problems is shown before the start, or to people who have not joined', async () => {
  const { id, url, entry } = await contest();
  const outsider = await signIn(`${randomUUID()}@college.test`);
  const secret = async (who: string) => {
    const all = await Promise.all([url, `${url}/problems/1`, `${url}/board`, '/api/contests', '/api/problems', '/api/problems/hidden'].map(async (p) => (await as(who, 'GET', p)).text()));
    return /secret/i.test(all.join());
  };
  assert.equal(await secret(student), false);
  assert.equal(await codeOf(await submit(entry)), 'CLOSED');

  await shift(id, -10, 50);
  assert.equal(await secret(student), true);
  assert.equal((await json(as(outsider, 'GET', url))).problems, null);
  assert.equal(await codeOf(await as(outsider, 'GET', `${url}/problems/1`)), 'NOT_OPEN');
  assert.equal(await codeOf(await submit(entry, randomUUID(), outsider)), 'CLOSED');
  assert.equal((await json(as(student, 'GET', url))).problems[0].checked, undefined);
});

test('the server decides when a contest ends, and a retry still finds what was sent in time', async () => {
  const { id, url, entry } = await contest();
  await shift(id, -60, 0.01); // ends in 0.6 seconds
  const key = randomUUID();
  const sent = await json(submit(entry, key));
  assert.ok(sent.id);
  await sleep(700);
  assert.deepEqual(await json(submit(entry, key)), sent);
  assert.equal(await codeOf(await submit(entry)), 'CLOSED');
  assert.equal((await db.query('SELECT 1 FROM submissions WHERE contest_id = $1', [id])).rowCount, 1);
  assert.equal(await codeOf(await as(student, 'PUT', `${url}/drafts`, { problem: 'hidden', language: 'python', source: 'x' })), 'NOT_RUNNING');
  assert.equal(await codeOf(await as(await signIn(`${randomUUID()}@college.test`), 'POST', `${url}/register`)), 'OVER');
});

test('practice gives no free tries while a problem is in a running contest', async () => {
  const { id, boss } = await contest({ problems: ['sum', 'hidden'] });
  assert.equal(await codeOf(await as(boss, 'POST', '/api/problems/hidden/publish')), 'IN_CONTEST');
  assert.equal((await submit()).status, 202);
  await shift(id, -1, 60);
  assert.equal(await codeOf(await submit()), 'CLOSED');
  await shift(id, -60, -1);
  assert.equal((await submit()).status, 202);
  assert.equal((await as(boss, 'POST', '/api/problems/hidden/publish')).status, 204);
});

test('contest submissions are judged before practice, and rejudges last', async () => {
  const { id, url, boss, entry } = await contest();
  await submit();
  await shift(id, -1, 60);
  await submit(entry);
  assert.equal((await judge('wrong_answer', 2)).source, entry.source);
  assert.deepEqual(await json(as(boss, 'POST', `${url}/problems/1/rejudge`)), { count: 1 });
  assert.deepEqual(await json(as(boss, 'POST', `${url}/problems/1/rejudge`)), { count: 0 }); // still waiting
  assert.equal((await claim()).samples, 0); // the practice problem has no samples
  assert.equal((await claim()).samples, 1);
});

test('the leaderboard counts penalties, freezes, and shows everything after the reveal', async () => {
  const { id, url, boss, entry } = await contest({ freezeMinutes: 60 });
  await shift(id, -30, 90);
  const key = randomUUID();
  await Promise.all(Array.from({ length: 5 }, () => submit(entry, key)));
  await judge('wrong_answer', 1); // on the sample, free
  await submit(entry);
  await judge('wrong_answer', 2);
  const before = await json(as(student, 'GET', `${url}/board`));
  assert.deepEqual(before.rows.map((r: any) => [r.name, r.solved, r.cells[0]]), [['Asha', 0, { minute: null, tries: 1, pending: 0 }]]);
  assert.ok(!JSON.stringify(before).includes('@'), 'no email addresses');

  await shift(id, -70, 50); // frozen for ten minutes now
  await db.query(`UPDATE submissions SET created_at = now() - interval '40 minutes' WHERE contest_id = $1`, [id]);
  await submit(entry);
  await judge('accepted');
  await sleep(2100); // the leaderboard is kept for two seconds
  const frozen = await json(as(student, 'GET', `${url}/board?everything=1`));
  assert.deepEqual([frozen.frozen, frozen.rows[0].solved, frozen.rows[0].cells[0].pending], [true, 0, 1]);
  assert.equal((await json(as(boss, 'GET', `${url}/board?everything=1`))).rows[0].solved, 1);
  assert.equal((await json(as(student, 'GET', url))).problems[0].minute, 70); // people see their own result
  assert.equal(await codeOf(await as(boss, 'POST', `${url}/reveal`)), 'NOT_OVER');

  await shift(id, -121, -1); // the attempt was two seconds ago, in minute 120
  assert.equal(await codeOf(await as(student, 'POST', `${url}/reveal`)), 'FORBIDDEN');
  assert.equal((await as(boss, 'POST', `${url}/reveal`)).status, 204);
  const res = await as(student, 'GET', `${url}/board`);
  const same = await as(student, 'GET', `${url}/board`, undefined, { 'If-None-Match': res.headers.get('etag')!, 'Cache-Control': 'max-age=0' });
  assert.equal(same.status, 304);
  assert.deepEqual([(await json(res)).frozen, (await json(as(boss, 'GET', `${url}/board`))).rows[0].penalty], [false, 140]);
});

test('during a rejudge the old verdict counts, then the new one', async () => {
  const { id, url, boss, entry } = await contest();
  await shift(id, -5, 60);
  const { id: sent } = await json(submit(entry));
  await judge('wrong_answer', 2);
  await as(boss, 'POST', `${url}/problems/1/rejudge`);
  assert.equal((await read(sent)).verdict, 'wrong_answer');
  await judge('accepted');
  assert.equal((await read(sent)).verdict, 'accepted');
  await as(boss, 'POST', `${url}/problems/1/rejudge`);
  await judge('judge_error');
  assert.equal((await read(sent)).verdict, 'accepted');
  assert.equal((await json(as(student, 'GET', url))).problems[0].minute, 5);
  // Waiting rejudges must not stop someone from submitting
  await as(boss, 'POST', `${url}/problems/1/rejudge`);
  assert.equal((await submit(entry)).status, 202);
  // Tests that the reference solution has not passed are not used for a rejudge
  await db.query(`UPDATE problems SET check_id = NULL WHERE slug = 'hidden'`);
  assert.equal(await codeOf(await as(boss, 'POST', `${url}/problems/1/rejudge`)), 'NOT_CHECKED');
});

test('a draft moves to another computer and stays private', async () => {
  const { id, url } = await contest();
  await shift(id, -5, 60);
  const other = await signIn(`${randomUUID()}@college.test`);
  await as(other, 'PATCH', '/api/me', { name: 'Ben' });
  await as(other, 'POST', `${url}/register`);
  for (const source of ['first', 'second']) {
    assert.equal((await as(student, 'PUT', `${url}/drafts`, { problem: 'hidden', language: 'cpp', source })).status, 204);
  }
  assert.deepEqual((await json(as(student, 'GET', `${url}/problems/1`))).drafts, { cpp: 'second' });
  assert.deepEqual((await json(as(other, 'GET', `${url}/problems/1`))).drafts, {});
});

test('questions are private until an organiser shares the answer', async () => {
  const { id, url, boss } = await contest();
  const other = await signIn(`${randomUUID()}@college.test`);
  await shift(id, -5, 60);
  const key = { 'Idempotency-Key': randomUUID() };
  await Promise.all([1, 2, 3].map(async () => assert.equal((await as(student, 'POST', `${url}/questions`, { text: 'Is zero allowed?', position: 1 }, key)).status, 204)));
  assert.equal(await codeOf(await as(other, 'POST', `${url}/questions`, { text: 'Hi', position: null })), 'NOT_OPEN');
  const seen = async (who: string) => (await json(as(who, 'GET', url))).questions;
  assert.equal((await seen(other)).length, 0);
  const [q, ...rest] = await seen(boss);
  assert.deepEqual([q.question, q.position, q.name, rest.length], ['Is zero allowed?', 1, 'Asha', 0]);
  assert.equal(await codeOf(await as(student, 'PATCH', `${url}/questions/${q.id}`, { answer: 'Yes', public: true })), 'FORBIDDEN');
  assert.equal((await as(boss, 'PATCH', `${url}/questions/${q.id}`, { answer: 'Yes', public: true })).status, 204);
  await as(boss, 'POST', `${url}/questions`, { text: 'Lunch is at one', position: null });
  await as(other, 'PATCH', '/api/me', { name: 'Ben' });
  await as(other, 'POST', `${url}/register`);
  assert.deepEqual((await seen(other)).map((x: any) => [x.question, x.answer, x.name]), [[null, 'Lunch is at one', null], ['Is zero allowed?', 'Yes', null]]);
});

test('organisers change a contest only in safe ways', async () => {
  const { id, url, boss, entry } = await contest();
  assert.equal(await codeOf(await as(student, 'POST', '/api/contests', contestBody())), 'FORBIDDEN');
  assert.equal(await codeOf(await as(boss, 'POST', `${url}/register`)), 'ORGANISER');
  assert.equal((await as(boss, 'POST', '/api/contests', contestBody({ endsAt: new Date(0).toISOString() }))).status, 422);
  assert.equal(await codeOf(await as(boss, 'POST', '/api/contests', contestBody({ problems: ['nope'] }))), 'UNKNOWN_PROBLEM');
  await db.query(`INSERT INTO problems (slug, time_limit_ms, memory_limit_mb) VALUES ('raw', 1000, 128)`);
  assert.equal(await codeOf(await as(boss, 'POST', '/api/contests', contestBody({ problems: ['raw'] }))), 'NOT_CHECKED');
  assert.equal(await count('contests'), 1); // a refused one leaves nothing behind
  assert.equal(await codeOf(await as(boss, 'DELETE', url)), 'IN_USE');

  await shift(id, -5, 60);
  await submit(entry);
  const { startsAt } = await json(as(boss, 'GET', url));
  assert.equal(await codeOf(await as(boss, 'PUT', url, contestBody())), 'STARTED');
  assert.equal(await codeOf(await as(boss, 'PUT', url, contestBody({ startsAt, problems: ['sum'] }))), 'HAS_SUBMISSIONS');
  await db.query(`UPDATE problems SET check_id = NULL WHERE slug = 'hidden'`); // under repair, and the end still moves
  assert.equal((await as(boss, 'PUT', url, contestBody({ startsAt, problems: ['sum', 'hidden'] }))).status, 204);
  assert.deepEqual((await json(as(student, 'GET', url))).problems.map((p: any) => [p.slug, p.pending]), [['sum', 0], ['hidden', 1]]);
  const empty = (await json(as(boss, 'POST', '/api/contests', contestBody({ problems: [] })))).id;
  assert.equal((await as(boss, 'DELETE', `/api/contests/${empty}`)).status, 204);
});

test('results open safely in a spreadsheet', async () => {
  const { url, boss } = await contest();
  await as(student, 'PATCH', '/api/me', { name: '=1+1,"x"' });
  assert.equal((await as(student, 'GET', `${url}/results.csv`)).status, 403);
  const csv = await (await as(boss, 'GET', `${url}/results.csv`)).text();
  assert.match(csv, /"1","'=1\+1,""x""","[^"]+@college\.test","0","0","","0"\r\n$/);
});

test('extending a frozen contest keeps hidden results hidden', async () => {
  const { id, url, boss, entry } = await contest({ freezeMinutes: 30 });
  await shift(id, -60, 10); // frozen for 20 minutes
  await submit(entry);
  await judge('accepted');
  const { startsAt } = await json(as(boss, 'GET', url));
  const endsAt = new Date(Date.now() + HOUR).toISOString();
  assert.equal((await as(boss, 'PUT', url, contestBody({ startsAt, endsAt, freezeMinutes: 30 }))).status, 204);
  const board = await json(as(student, 'GET', `${url}/board`));
  assert.deepEqual([board.frozen, board.rows[0].solved], [true, 0]);
});

test('a problem cannot be in two contests that have not ended', async () => {
  const { id, boss } = await contest();
  assert.equal(await codeOf(await as(boss, 'POST', '/api/contests', contestBody())), 'IN_ANOTHER_CONTEST');
  await shift(id, -60, -1);
  const key = { 'Idempotency-Key': randomUUID() };
  const [a, b] = await Promise.all([1, 2].map(() => json(as(boss, 'POST', '/api/contests', contestBody(), key))));
  assert.ok(a.id && a.id === b.id, 'a retry creates one contest');
  assert.equal(await count('contests'), 2);
});

test('making a test a sample later does not change old penalties', async () => {
  const { id, url, entry } = await contest();
  await shift(id, -5, 60);
  await submit(entry);
  await judge('wrong_answer', 2);
  await db.query('UPDATE problem_tests SET sample = true');
  assert.equal((await json(as(student, 'GET', url))).problems[0].tries, 1);
});

test('final results wait for every verdict, and a failed rejudge is reported', async () => {
  const { id, url, boss, entry } = await contest({ freezeMinutes: 5 });
  await shift(id, -5, 60);
  await submit(entry);
  await judge('wrong_answer', 2);
  await shift(id, -60, -1);
  await as(boss, 'POST', `${url}/problems/1/rejudge`);
  assert.equal(await codeOf(await as(boss, 'POST', `${url}/reveal`)), 'STILL_JUDGING');
  assert.equal(await codeOf(await as(boss, 'GET', `${url}/results.csv`)), 'STILL_JUDGING');
  await judge('judge_error');
  assert.equal((await json(as(boss, 'GET', url))).failed, 1);
  assert.equal((await json(as(student, 'GET', url))).failed, undefined);
  assert.equal((await as(boss, 'POST', `${url}/reveal`)).status, 204);
});

test('nobody can flood the judge with parallel submissions, checks or a problem without tests', async () => {
  const { id, boss, entry } = await contest();
  const source = { title: 'T', statement: 'S', timeLimitMs: 1000, memoryLimitMb: 128, referenceLanguage: 'python', referenceSource: 'x' };
  const put = (tests: object[]) => as(boss, 'PUT', '/api/problems/hidden', { ...source, tests });
  assert.equal(await codeOf(await put([])), 'IN_CONTEST');
  const checks: number[] = [];
  for (let i = 0; i < 4; i++) {
    await put([{ input: '1', expected: '1', sample: true }]);
    checks.push((await as(boss, 'POST', '/api/problems/hidden/check')).status);
  }
  assert.deepEqual(checks, [202, 202, 202, 429]);
  await shift(id, -5, 60);
  const sent = await Promise.all(Array.from({ length: 15 }, () => submit(entry)));
  assert.equal(sent.filter((r) => r.status === 202).length, 5);
});

test('a contest submission does not tell whether a hidden problem exists', async () => {
  const { id, entry } = await contest({ problems: [] });
  await shift(id, -5, 60);
  assert.equal(await codeOf(await submit(entry)), 'CLOSED');
  assert.equal(await codeOf(await submit({ ...entry, problem: 'nope' })), 'CLOSED');
});
