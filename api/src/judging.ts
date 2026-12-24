import type pg from 'pg';
import { z } from 'zod';
import { transaction } from './db.ts';
import { Id, Language, text, type User } from './http.ts';

/** After this many attempts the judge itself is failing, so stop instead of looping for ever. */
const MAX_ATTEMPTS = 3;
/** The queue is first come, first served, so one person may not fill it. */
export const MAX_UNFINISHED = 3;
/** More in a contest, where people send several problems in the last minute. */
const MAX_UNFINISHED_IN_CONTEST = 5;

export const NewSubmission = z.strictObject({
  problem: z.string().min(1).max(100),
  language: Language,
  source: text(65536).min(1),
  contest: Id.optional(),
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

/** SQL: the judging that counts for submission `s`. During a rejudge that is the old verdict, and a failing judge never replaces a real one. */
export const CURRENT = `JOIN LATERAL (SELECT * FROM judgings WHERE submission_id = s.id
  ORDER BY coalesce(verdict, 'judge_error') <> 'judge_error' DESC, id DESC LIMIT 1) j ON true`;

/** SQL: `$7` is the contest. Practice is closed while the problem is in a running contest, or it would give free tries. */
const OPEN = `CASE WHEN $7::bigint IS NULL THEN p.published AND NOT EXISTS (
    SELECT 1 FROM contest_problems cp JOIN contests c ON c.id = cp.contest_id
    WHERE cp.problem_id = p.id AND now() >= c.starts_at AND now() < c.ends_at)
  ELSE p.author_id IS DISTINCT FROM $5 AND EXISTS (
    SELECT 1 FROM contests c JOIN contest_problems cp ON cp.contest_id = c.id JOIN registrations r ON r.contest_id = c.id
    WHERE c.id = $7 AND cp.problem_id = p.id AND r.user_id = $5 AND now() >= c.starts_at AND now() < c.ends_at) END`;

export type Submitted = { id: string } | 'unknown_problem' | 'closed' | 'key_reused' | 'busy';

/** Save and queue in one statement, so a crash cannot leave a submission that is never judged, and one clock decides if it is in time. */
export const submit = (pool: pg.Pool, userId: string, key: string, s: NewSubmission): Promise<Submitted> => transaction(pool, async (db) => {
  const contest = s.contest ?? null;
  // One at a time for each person, or many requests at once would all count the same unfinished ones
  await db.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  const created = await db.query<{ id: string }>(
    `WITH s AS (
       INSERT INTO submissions (idempotency_key, problem_id, language, source, user_id, contest_id)
       SELECT $1, p.id, $3, $4, $5, $7 FROM problems p WHERE p.slug = $2 AND ${OPEN}
         AND (SELECT count(*) FROM judgings j JOIN submissions o ON o.id = j.submission_id
              WHERE j.status <> 'done' AND j.priority < 2 AND o.user_id = $5) < $6
       ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING id
     ), j AS (INSERT INTO judgings (submission_id, priority) SELECT id, $8 FROM s)
     SELECT id FROM s`,
    [key, s.problem, s.language, s.source, userId, contest ? MAX_UNFINISHED_IN_CONTEST : MAX_UNFINISHED, contest, contest ? 0 : 1],
  );
  if (created.rows[0]) return created.rows[0];

  // Looked up before anything else, so a retry after the end still finds what was sent in time
  const { rows } = await db.query<{ id: string; same: boolean }>(
    `SELECT s.id, (p.slug = $2 AND s.language = $3 AND s.source = $4 AND s.contest_id IS NOT DISTINCT FROM $6) AS same
     FROM submissions s JOIN problems p ON p.id = s.problem_id WHERE s.idempotency_key = $1 AND s.user_id = $5`,
    [key, s.problem, s.language, s.source, userId, contest],
  );
  if (rows[0]) return rows[0].same ? { id: rows[0].id } : 'key_reused';
  const { rows: [p] } = await db.query<{ open: boolean; published: boolean }>(
    `SELECT ${OPEN.replaceAll('$7', '$3').replaceAll('$5', '$2')} AS open, p.published FROM problems p WHERE p.slug = $1`,
    [s.problem, userId, contest],
  );
  if (p?.open) return 'busy';
  // In a contest the answer never tells whether a hidden problem exists
  return contest || p?.published ? 'closed' : 'unknown_problem';
});

/** A submission and its verdict, for the person who submitted, or anyone who may edit the problem it checks. `ahead` tells someone waiting that the queue is moving. */
export async function getSubmission(db: pg.Pool, user: User, id: string) {
  const { rows } = await db.query(
    `SELECT s.id, s.language, s.created_at AS "createdAt", j.status, j.verdict, j.failed_test AS "failedTest",
            j.cpu_ms AS "cpuMs", j.memory_kb AS "memoryKb", j.message,
            CASE WHEN j.status = 'queued' THEN
              (SELECT count(*)::int FROM judgings q WHERE q.status <> 'done' AND (q.priority, q.id) < (j.priority, j.id)) END AS ahead
     FROM submissions s ${CURRENT}
     WHERE s.id = $1 AND (s.user_id = $2 OR EXISTS (
       SELECT 1 FROM problems WHERE check_id = s.id AND ($3 = 'organiser' OR ($3 = 'setter' AND author_id = $2))))`,
    [id, user.id, user.role],
  );
  return rows[0];
}

/** Someone's own submissions to one problem, newest first. `before` continues the list. */
export async function listSubmissions(db: pg.Pool, userId: string, problem: string, contest: string | undefined, before: string | undefined) {
  const { rows } = await db.query(
    `SELECT s.id, s.language, s.created_at AS "createdAt", j.status, j.verdict, j.failed_test AS "failedTest"
     FROM submissions s JOIN problems p ON p.id = s.problem_id
     ${CURRENT}
     WHERE s.user_id = $1 AND p.slug = $2 AND ($3::bigint IS NULL OR s.id < $3) AND ($4::bigint IS NULL OR s.contest_id = $4) ORDER BY s.id DESC LIMIT 20`,
    [userId, problem, before ?? null, contest ?? null],
  );
  return rows;
}

/** Take the first job that is waiting or whose worker stopped renewing its lease. */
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
       ORDER BY priority, id LIMIT 1 FOR UPDATE SKIP LOCKED
     ), taken AS (
       UPDATE judgings j SET status = 'running', attempt = attempt + 1, lease_until = now() + $1 * interval '1 second',
         samples = (SELECT count(*) FROM problem_tests t JOIN submissions s ON s.problem_id = t.problem_id WHERE s.id = j.submission_id AND t.sample)
       FROM next WHERE j.id = next.id RETURNING j.id, j.attempt, j.submission_id, j.samples
     )
     SELECT t.id, t.attempt, s.language, s.source, p.time_limit_ms AS "timeLimitMs", p.memory_limit_mb AS "memoryLimitMb",
            (SELECT coalesce(json_agg(json_build_object('input', input, 'expected', expected) ORDER BY position), '[]')
             FROM problem_tests WHERE problem_id = p.id) AS tests,
            t.samples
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
