import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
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
const A = 'a'.repeat(32);
const J = 'j'.repeat(32);
const sum = { problem: 'sum', language: 'python', source: 'print(1)' };

const post = (path: string, token: string, body: unknown, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { ...auth(token), ...headers }, body: JSON.stringify(body) });
const submit = (body: unknown = sum, key: string = randomUUID()) => post('/api/submissions', A, body, { 'Idempotency-Key': key });
const claim = async () => {
  const res = await post('/api/judge/claims', J, {});
  return res.status === 204 ? null : ((await res.json()) as any);
};
const accepted = (attempt: number) => ({ attempt, verdict: 'accepted', failedTest: null, cpuMs: 5, memoryKb: 900, message: '' });
const finish = (id: string, body: unknown) => post(`/api/judge/jobs/${id}/result`, J, body);
const expireLeases = () => db.query(`UPDATE judgings SET lease_until = now() - interval '1 second' WHERE status = 'running'`);
const read = async (id: string) => (await (await fetch(`${base}/api/submissions/${id}`, { headers: auth(A) })).json()) as any;
const count = async (table: string) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = name;
  db = new pg.Pool({ connectionString: url.href });
  await Promise.all([migrate(db), migrate(db)]); // two servers starting at once
  server = createApp(db, { apiToken: A, judgeToken: J, leaseSeconds: 30 }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await db.end();
  // The pool does not wait until its connections are really closed
  while ((await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [name])).rowCount) await sleep(20);
  await admin.query(`DROP DATABASE ${name}`);
  await admin.end();
});
beforeEach(async () => {
  await db.query('TRUNCATE problems, submissions CASCADE');
  await db.query(`WITH p AS (INSERT INTO problems (slug, time_limit_ms, memory_limit_mb) VALUES ('sum', 1000, 128) RETURNING id)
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
  await Promise.all(Array.from({ length: 40 }, () => submit()));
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
  assert.equal((await fetch(`${base}/api/submissions/1%20or%201`, { headers: auth(A) })).status, 422);
  assert.equal((await fetch(`${base}/api/submissions/999`, { headers: auth(A) })).status, 404);
  assert.equal(await count('submissions'), 0);
});

test('each token opens only its own door', async () => {
  assert.equal((await post('/api/submissions', J, sum)).status, 401);
  assert.equal((await post('/api/judge/claims', A, {})).status, 401);
  assert.equal((await fetch(`${base}/api/submissions/1`)).status, 401);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
