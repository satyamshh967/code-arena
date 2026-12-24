// Starts the real API and the real judge, and kills the judge in the middle of a job.
// Needs Docker, Postgres and the language images. JUDGE_BIN is the built worker.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const name = `test_${randomUUID().replaceAll('-', '')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = name;
const env = {
  ...process.env, DATABASE_URL: url.href, PORT: '4100', LEASE_SECONDS: '3',
  JUDGE_TOKEN: randomBytes(32).toString('hex'), PUBLIC_URL: 'http://localhost:4100', ORGANISER_EMAIL: 'boss@college.test',
  SMTP_URL: 'smtp://localhost:1', MAIL_FROM: 'arena@college.test', // no mail is sent here
  API_URL: 'http://localhost:4100', JUDGE_NAME: 'crash-test', JUDGE_SLOTS: '2',
};
const running = new Set<ChildProcess>();
let db: pg.Client;

function start(cmd: string, args: string[] = []) {
  const child = spawn(cmd, args, { env, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  running.add(child);
  child.once('exit', () => running.delete(child));
  return child;
}
const startApi = async () => {
  const child = start(process.execPath, ['src/index.ts']);
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${env.API_URL}/health`).then((r) => r.ok, () => false)) return child;
    await sleep(100);
  }
  throw new Error('the API did not start');
};
const startJudge = () => start(process.env.JUDGE_BIN!);
const stop = async (child: ChildProcess, signal: NodeJS.Signals) => {
  const exited = once(child, 'exit');
  child.kill(signal);
  await exited;
};
const session = randomBytes(32).toString('base64url');
const headers = { Cookie: `session=${session}`, 'Content-Type': 'application/json' };
async function submit(source: string, key: string = randomUUID()): Promise<string> {
  const res = await fetch(`${env.API_URL}/api/submissions`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key },
    body: JSON.stringify({ problem: 'echo', language: 'python', source }),
  });
  assert.equal(res.status, 202);
  return ((await res.json()) as { id: string }).id;
}
async function until(id: string, done: (s: any) => boolean) {
  for (let i = 0; i < 300; i++) {
    const s = await (await fetch(`${env.API_URL}/api/submissions/${id}`, { headers })).json();
    if (done(s)) return s as any;
    await sleep(100);
  }
  throw new Error(`submission ${id} did not finish`);
}
const attempts = async (id: string) =>
  (await db.query('SELECT attempt FROM judgings WHERE submission_id = $1', [id])).rows.map((r) => r.attempt);
const slow = 'import time\ntime.sleep(2)\nprint(input())';

before(async () => {
  assert.ok(process.env.JUDGE_BIN && process.env.JUDGE_RUNTIME, 'set JUDGE_BIN and JUDGE_RUNTIME');
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await startApi().then((child) => stop(child, 'SIGTERM')); // creates the tables, and stops cleanly
  db = new pg.Client({ connectionString: url.href });
  await db.connect();
  await db.query(`WITH p AS (INSERT INTO problems (slug, published, time_limit_ms, memory_limit_mb) VALUES ('echo', true, 2000, 64) RETURNING id)
                  INSERT INTO problem_tests SELECT id, 1, 'hi', 'hi' FROM p`);
  await db.query(`WITH u AS (INSERT INTO users (email) VALUES ('student@college.test') RETURNING id)
                  INSERT INTO sessions SELECT $1, id, now() + interval '1 hour' FROM u`, [createHash('sha256').update(session).digest()]);
});
after(async () => {
  await Promise.all([...running].map((c) => stop(c, 'SIGTERM')));
  await db.end();
  await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end();
});

test('a killed judge loses nothing, and its container is removed', async () => {
  await startApi();
  const judge = startJudge();
  const id = await submit(slow);
  await until(id, (s) => s.status === 'running');
  await sleep(500);
  await stop(judge, 'SIGKILL');
  startJudge();
  assert.equal((await until(id, (s) => s.status === 'done')).verdict, 'accepted');
  assert.deepEqual(await attempts(id), [2]);
  const left = () => execFileSync('docker', ['ps', '-aq', '--filter', 'label=codearena.judge=crash-test'], { encoding: 'utf8' });
  for (let i = 0; i < 30 && left(); i++) await sleep(500); // the judge cleans up every 10 seconds
  assert.equal(left(), '');
});

test('the API can restart while a job runs', async () => {
  const api = [...running].find((c) => c.spawnargs.includes('src/index.ts'))!;
  const id = await submit(slow);
  await until(id, (s) => s.status === 'running');
  await stop(api, 'SIGKILL');
  await sleep(1000);
  await startApi();
  assert.equal((await until(id, (s) => s.status === 'done')).verdict, 'accepted');
  assert.equal((await attempts(id)).length, 1);
});

test('a judge that is asked to stop finishes its job first', async () => {
  const judge = [...running].find((c) => c.spawnfile === process.env.JUDGE_BIN)!;
  const id = await submit(slow);
  await until(id, (s) => s.status === 'running');
  const exited = once(judge, 'exit');
  process.kill(-judge.pid!, 'SIGINT'); // Ctrl-C reaches the whole process group
  await exited;
  const s = await until(id, () => true);
  assert.equal(s.verdict, 'accepted');
  assert.deepEqual(await attempts(id), [1]);
});
