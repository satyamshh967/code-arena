import type pg from 'pg';
import { z } from 'zod';
import { Language, text, type User } from './http.ts';

/** After this many attempts the judge itself is failing, so stop instead of looping for ever. */
const MAX_ATTEMPTS = 3;
/** The queue is first come, first served, so one person may not fill it. */
const MAX_UNFINISHED = 3;

export const NewSubmission = z.strictObject({
  problem: z.string().min(1).max(100),
  language: Language,
  source: text(65536).min(1),
});
export type NewSubmission = z.infer<typeof NewSubmission>;

export const Result = z.strictObject({
  attempt: z.int().positive(),
  verdict: z.enum(['accepted', 'wrong_answer', 'time_limit', 'memory_limit', 'runtime_error', 'compile_error', 'judge_error']),
  failedTest: z.int().positive().nullable(),
  cpuMs: z.int().nonnegative(),
  memoryKb: z.int().nonnegative(),
  message: z.string().max(10000).transform((s) => s.replaceAll('\0', '')),
});
export type Result = z.infer<typeof Result>;

export type Submitted = { id: string } | 'unknown_problem' | 'key_reused' | 'busy';

/** Save and queue in one statement, so a crash cannot leave a submission that is never judged. */
export async function submit(db: pg.Pool, userId: string, key: string, s: NewSubmission): Promise<Submitted> {
  const created = await db.query<{ id: string }>(
    `WITH s AS (
       INSERT INTO submissions (idempotency_key, problem_id, language, source, user_id)
       SELECT $1, id, $3, $4, $5 FROM problems WHERE slug = $2 AND published
         AND (SELECT count(*) FROM judgings j JOIN submissions o ON o.id = j.submission_id
              WHERE j.status <> 'done' AND o.user_id = $5) < $6
       ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING id
     ), j AS (INSERT INTO judgings (submission_id) SELECT id FROM s)
     SELECT id FROM s`,
    [key, s.problem, s.language, s.source, userId, MAX_UNFINISHED],
  );
  if (created.rows[0]) return created.rows[0];

  const { rows } = await db.query<{ id: string; same: boolean }>(
    `SELECT s.id, (p.slug = $2 AND s.language = $3 AND s.source = $4) AS same
     FROM submissions s JOIN problems p ON p.id = s.problem_id WHERE s.idempotency_key = $1 AND s.user_id = $5`,
    [key, s.problem, s.language, s.source, userId],
  );
  if (!rows[0]) {
    const { rowCount } = await db.query('SELECT 1 FROM problems WHERE slug = $1 AND published', [s.problem]);
    return rowCount ? 'busy' : 'unknown_problem';
  }
  return rows[0].same ? { id: rows[0].id } : 'key_reused';
}

/** The latest judging, for the person who submitted, or anyone who may edit the problem it checks. `ahead` tells someone waiting that the queue is moving. */
export async function getSubmission(db: pg.Pool, user: User, id: string) {
  const { rows } = await db.query(
    `SELECT s.id, s.language, s.created_at AS "createdAt", j.status, j.verdict, j.failed_test AS "failedTest",
            j.cpu_ms AS "cpuMs", j.memory_kb AS "memoryKb", j.message,
            CASE WHEN j.status = 'queued' THEN
              (SELECT count(*)::int FROM judgings q WHERE q.status <> 'done' AND q.id < j.id) END AS ahead
     FROM submissions s JOIN judgings j ON j.submission_id = s.id
     WHERE s.id = $1 AND (s.user_id = $2 OR EXISTS (
       SELECT 1 FROM problems WHERE check_id = s.id AND ($3 = 'organiser' OR ($3 = 'setter' AND author_id = $2))))
     ORDER BY j.id DESC LIMIT 1`,
    [id, user.id, user.role],
  );
  return rows[0];
}

/** Someone's own submissions to one problem, newest first. `before` continues the list. */
export async function listSubmissions(db: pg.Pool, userId: string, problem: string, before: string | undefined) {
  const { rows } = await db.query(
    `SELECT s.id, s.language, s.created_at AS "createdAt", j.status, j.verdict, j.failed_test AS "failedTest"
     FROM submissions s JOIN problems p ON p.id = s.problem_id
     JOIN LATERAL (SELECT * FROM judgings WHERE submission_id = s.id ORDER BY id DESC LIMIT 1) j ON true
     WHERE s.user_id = $1 AND p.slug = $2 AND ($3::bigint IS NULL OR s.id < $3) ORDER BY s.id DESC LIMIT 20`,
    [userId, problem, before ?? null],
  );
  return rows;
}

/** Take the oldest job that is waiting or whose worker stopped renewing its lease. */
export async function claim(db: pg.Pool, leaseSeconds: number) {
  await db.query(
    `UPDATE judgings SET status = 'done', verdict = 'judge_error', lease_until = NULL, finished_at = now()
     WHERE status = 'running' AND lease_until < now() AND attempt >= $1`,
    [MAX_ATTEMPTS],
  );
  // shortcut: every claim sends all test data, cache tests on the judge when problems reach several MB
  const { rows } = await db.query(
    `WITH next AS (
       SELECT id FROM judgings
       WHERE status = 'queued' OR (status = 'running' AND lease_until < now() AND attempt < $2)
       ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
     ), taken AS (
       UPDATE judgings j SET status = 'running', attempt = attempt + 1, lease_until = now() + $1 * interval '1 second'
       FROM next WHERE j.id = next.id RETURNING j.id, j.attempt, j.submission_id
     )
     SELECT t.id, t.attempt, s.language, s.source, p.time_limit_ms AS "timeLimitMs", p.memory_limit_mb AS "memoryLimitMb",
            (SELECT coalesce(json_agg(json_build_object('input', input, 'expected', expected) ORDER BY position), '[]')
             FROM problem_tests WHERE problem_id = p.id) AS tests,
            (SELECT count(*)::int FROM problem_tests WHERE problem_id = p.id AND sample) AS samples
     FROM taken t JOIN submissions s ON s.id = t.submission_id JOIN problems p ON p.id = s.problem_id`,
    [leaseSeconds, MAX_ATTEMPTS],
  );
  return rows[0];
}

/** False means another attempt owns the job, so this worker must drop it. */
export async function renew(db: pg.Pool, id: string, attempt: number, leaseSeconds: number): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE judgings SET lease_until = now() + $3 * interval '1 second'
     WHERE id = $1 AND attempt = $2 AND status = 'running'`,
    [id, attempt, leaseSeconds],
  );
  return rowCount === 1;
}

/** Record the verdict once. Repeating the winning attempt's report succeeds, and any other attempt is refused. */
export async function finish(db: pg.Pool, id: string, r: Result): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE judgings SET status = 'done', lease_until = NULL, finished_at = now(),
            verdict = $3, failed_test = $4, cpu_ms = $5, memory_kb = $6, message = $7
     WHERE id = $1 AND attempt = $2 AND status = 'running'`,
    [id, r.attempt, r.verdict, r.failedTest, r.cpuMs, r.memoryKb, r.message],
  );
  if (rowCount === 1) return true;
  const { rows } = await db.query(
    `SELECT 1 FROM judgings WHERE id = $1 AND attempt = $2 AND status = 'done' AND verdict = $3`,
    [id, r.attempt, r.verdict],
  );
  return rows.length === 1;
}
