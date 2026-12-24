import { randomUUID } from 'node:crypto';
import express, { type Response } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { transaction } from './db.ts';
import { CURRENT, MAX_UNFINISHED } from './judging.ts';
import { HttpError, Language, Page, PAGE_SIZE, requireUser, text, type User, userOf } from './http.ts';

const NewProblem = z.strictObject({
  slug: z.string().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use small letters, numbers and single dashes'),
  title: text(120).trim().min(1),
});
const Source = z.strictObject({
  title: text(120).trim().min(1),
  statement: text(100_000),
  timeLimitMs: z.int().min(100).max(10_000),
  memoryLimitMb: z.int().min(16).max(512),
  tests: z.array(z.strictObject({ input: text(1_000_000), expected: text(1_000_000), sample: z.boolean() })).max(100),
  referenceLanguage: Language,
  referenceSource: text(65_536),
});

/** SQL: problem `$1` is in a contest that has not ended */
const IN_CONTEST = 'SELECT 1 FROM contest_problems cp JOIN contests c ON c.id = cp.contest_id WHERE cp.problem_id = $1 AND now() < c.ends_at';
const notFound = () => new HttpError(404, 'NOT_FOUND', 'No such problem');
const published = () => new HttpError(409, 'PUBLISHED', 'Unpublish the problem before you change it');

/** SQL: the reference solution of problem `p` passes its current tests */
export const CHECKED = `EXISTS (SELECT 1 FROM judgings WHERE submission_id = p.check_id AND verdict = 'accepted')`;

/** What students may see. Hidden tests and the reference solution are never selected here. */
export async function shownProblem(db: pg.Pool, user: User | undefined, slug: string, inContest = false) {
  const { rows } = await db.query(
    `SELECT slug, title, statement, published, time_limit_ms AS "timeLimitMs", memory_limit_mb AS "memoryLimitMb", e.may AS "canEdit",
            (SELECT coalesce(json_agg(json_build_object('input', input, 'expected', expected) ORDER BY position), '[]')
             FROM problem_tests WHERE problem_id = p.id AND sample) AS samples
     FROM problems p, LATERAL (SELECT coalesce($3 OR ($4 AND author_id = $2), false) AS may) e
     WHERE slug = $1 AND (published OR e.may OR $5)`,
    [slug, user?.id ?? null, user?.role === 'organiser', user?.role === 'setter', inContest],
  );
  return rows[0];
}

export function problemRoutes(db: pg.Pool) {
  const router = express.Router();
  const setter = requireUser('setter', 'organiser');

  /** The problem, if this person may edit it. Others get the same answer as for a problem that does not exist. */
  async function editable(q: pg.Pool | pg.PoolClient, slug: string, res: Response, lock = '') {
    const { rows } = await q.query(
      `SELECT * FROM problems WHERE slug = $1 AND (author_id = $2 OR $3) ${lock}`,
      [slug, userOf(res).id, userOf(res).role === 'organiser'],
    );
    if (!rows[0]) throw notFound();
    return rows[0];
  }

  router.get('/', async (req, res) => {
    const { page } = z.object({ page: Page }).parse(req.query);
    const user = res.locals.user as User | undefined;
    const { rows } = await db.query(
      `SELECT p.slug, p.title, p.published, count(*) OVER ()::int AS total,
              EXISTS (SELECT 1 FROM submissions s ${CURRENT}
                      WHERE s.user_id = $1 AND s.problem_id = p.id AND j.verdict = 'accepted') AS solved
       FROM problems p WHERE p.published OR $3 OR ($2 AND p.author_id = $1)
       ORDER BY p.id DESC LIMIT $4 OFFSET $5`,
      [user?.id ?? null, user?.role === 'setter', user?.role === 'organiser', PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    res.json({ problems: rows.map(({ total, ...p }) => p), total: rows[0]?.total ?? 0, pageSize: PAGE_SIZE });
  });

  router.get('/:slug', async (req, res) => {
    const problem = await shownProblem(db, res.locals.user, req.params.slug);
    if (!problem) throw notFound();
    res.json(problem);
  });

  router.post('/', setter, async (req, res) => {
    const p = NewProblem.parse(req.body);
    const { rowCount } = await db.query(
      `INSERT INTO problems (slug, title, author_id, time_limit_ms, memory_limit_mb) VALUES ($1, $2, $3, 1000, 256)
       ON CONFLICT (slug) DO NOTHING`,
      [p.slug, p.title, userOf(res).id],
    );
    if (!rowCount) throw new HttpError(409, 'SLUG_TAKEN', 'Another problem already uses this address');
    res.status(201).json({ slug: p.slug });
  });

  router.get('/:slug/source', setter, async (req, res) => {
    const p = await editable(db, req.params.slug as string, res);
    const { rows } = await db.query('SELECT input, expected, sample FROM problem_tests WHERE problem_id = $1 ORDER BY position', [p.id]);
    res.json({
      slug: p.slug, title: p.title, statement: p.statement, published: p.published, timeLimitMs: p.time_limit_ms,
      memoryLimitMb: p.memory_limit_mb, referenceLanguage: p.reference_language, referenceSource: p.reference_source,
      checkId: p.check_id, tests: rows,
    });
  });

  router.put('/:slug', setter, async (req, res) => {
    const s = Source.parse(req.body);
    await transaction(db, async (c) => {
      const p = await editable(c, req.params.slug as string, res, 'FOR UPDATE');
      if (p.published) throw published();
      // The judge cannot judge without tests, and would keep trying
      if (!s.tests.length && (await c.query(IN_CONTEST, [p.id])).rowCount) throw new HttpError(409, 'IN_CONTEST', 'This problem is in a contest, so it needs at least one test');
      await c.query(
        `UPDATE problems SET title = $2, statement = $3, time_limit_ms = $4, memory_limit_mb = $5,
                reference_language = $6, reference_source = $7, check_id = NULL WHERE id = $1`,
        [p.id, s.title, s.statement, s.timeLimitMs, s.memoryLimitMb, s.referenceLanguage, s.referenceSource],
      );
      await c.query('DELETE FROM problem_tests WHERE problem_id = $1', [p.id]);
      // Samples come first, so a failed one can show the program's output before any hidden test has run
      const tests = [...s.tests.filter((t) => t.sample), ...s.tests.filter((t) => !t.sample)];
      await c.query(
        `INSERT INTO problem_tests (problem_id, position, input, expected, sample)
         SELECT $1, n, t->>'input', t->>'expected', (t->>'sample')::boolean
         FROM json_array_elements($2) WITH ORDINALITY AS x(t, n)`,
        [p.id, JSON.stringify(tests)],
      );
    });
    res.sendStatus(204);
  });

  /** Judges the reference solution. Asking again while it runs returns the same check. */
  router.post('/:slug/check', setter, async (req, res) => {
    const id = await transaction(db, async (c) => {
      const p = await editable(c, req.params.slug as string, res, 'FOR UPDATE');
      if (p.published) throw published();
      const running = await c.query(`SELECT 1 FROM judgings WHERE submission_id = $1 AND status <> 'done'`, [p.check_id]);
      if (running.rowCount) return p.check_id as string;
      const tests = await c.query('SELECT 1 FROM problem_tests WHERE problem_id = $1 LIMIT 1', [p.id]);
      if (!tests.rowCount || !p.reference_source) {
        throw new HttpError(422, 'INCOMPLETE', 'Add at least one test and a reference solution first');
      }
      const { rows: [mine] } = await c.query(
        `SELECT count(*)::int AS n FROM judgings j JOIN submissions s ON s.id = j.submission_id WHERE j.status <> 'done' AND s.user_id = $1`, [userOf(res).id]);
      if (mine.n >= MAX_UNFINISHED) throw new HttpError(429, 'STILL_JUDGING', 'Wait for your last checks to finish first');
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO submissions (user_id, idempotency_key, problem_id, language, source) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [userOf(res).id, randomUUID(), p.id, p.reference_language, p.reference_source],
      );
      await c.query('INSERT INTO judgings (submission_id, priority) VALUES ($1, 0)', [rows[0]!.id]);
      await c.query('UPDATE problems SET check_id = $2 WHERE id = $1', [p.id, rows[0]!.id]);
      return rows[0]!.id;
    });
    res.status(202).json({ id });
  });

  router.post('/:slug/publish', setter, async (req, res) => {
    const p = await editable(db, req.params.slug as string, res);
    if (!p.statement.trim()) throw new HttpError(422, 'INCOMPLETE', 'Write the statement first');
    const contest = await db.query(IN_CONTEST, [p.id]);
    if (contest.rowCount) throw new HttpError(409, 'IN_CONTEST', 'This problem is in a contest that has not ended, so it must stay hidden');
    const { rowCount } = await db.query(
      `UPDATE problems p SET published = true WHERE id = $1 AND ${CHECKED}`,
      [p.id],
    );
    if (!rowCount) throw new HttpError(409, 'NOT_CHECKED', 'The reference solution must pass every test before you publish');
    res.sendStatus(204);
  });
  router.post('/:slug/unpublish', setter, async (req, res) => {
    const p = await editable(db, req.params.slug as string, res);
    await db.query('UPDATE problems SET published = false WHERE id = $1', [p.id]);
    res.sendStatus(204);
  });
  return router;
}
