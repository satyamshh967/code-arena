import express, { type Response } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { transaction } from './db.ts';
import { HttpError, Id, Key, Language, limiter, Page, PAGE_SIZE, requireUser, text, type User, userOf } from './http.ts';
import { CURRENT } from './judging.ts';
import { CHECKED, shownProblem } from './problems.ts';
import { type Attempt, standings } from './standings.ts';

const Contest = z.strictObject({
  title: text(120).trim().min(1),
  description: text(20_000),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  freezeMinutes: z.int().min(0).max(10_000),
  problems: z.array(z.string().max(100)).max(26),
}).refine((c) => Date.parse(c.endsAt) > Date.parse(c.startsAt), 'The contest must end after it starts')
  .refine((c) => new Set(c.problems).size === c.problems.length, 'Each problem can be used once');
const Position = z.coerce.number().int().min(1).max(26);

type Phase = 'before' | 'running' | 'over';
type Found = {
  id: string; title: string; description: string; startsAt: Date; endsAt: Date; freezeMinutes: number; revealed: boolean;
  now: Date; phase: Phase; frozen: boolean; registered: boolean; people: number;
};

const BOARD_SECONDS = 2;
const notFound = () => new HttpError(404, 'NOT_FOUND', 'No such contest');

export function contestRoutes(db: pg.Pool) {
  const router = express.Router();
  const organiser = requireUser('organiser');
  const manages = (res: Response) => (res.locals.user as User | undefined)?.role === 'organiser';

  /** The database's clock decides everything, so every server and every student follows the same one. */
  async function find(req: express.Request, res: Response): Promise<Found> {
    const { rows } = await db.query<Found>(
      `SELECT id, title, description, starts_at AS "startsAt", ends_at AS "endsAt", freeze_minutes AS "freezeMinutes", revealed, now(),
              CASE WHEN now() < starts_at THEN 'before' WHEN now() < ends_at THEN 'running' ELSE 'over' END AS phase,
              freeze_minutes > 0 AND NOT revealed AND now() >= ends_at - freeze_minutes * interval '1 minute' AS frozen,
              EXISTS (SELECT 1 FROM registrations WHERE contest_id = c.id AND user_id = $2) AS registered,
              (SELECT count(*)::int FROM registrations WHERE contest_id = c.id) AS people
       FROM contests c WHERE id = $1`,
      [Id.parse(req.params.id), (res.locals.user as User | undefined)?.id ?? null],
    );
    if (!rows[0]) throw notFound();
    return rows[0];
  }
  const seesProblems = (c: Found, res: Response) => manages(res) || c.phase === 'over' || (c.phase === 'running' && c.registered);

  const problemsOf = async (id: string) => (await db.query<{ position: number; slug: string; title: string; published: boolean; checked: boolean }>(
    `SELECT cp.position, p.slug, p.title, p.published, (p.published OR ${CHECKED}) AS checked
     FROM contest_problems cp JOIN problems p ON p.id = cp.problem_id WHERE cp.contest_id = $1 ORDER BY cp.position`, [id],
  )).rows;

  /** Every attempt in a contest, or those of one person. */
  const attemptsOf = async (id: string, userId: string | null = null) => (await db.query<Attempt>(
    `SELECT s.user_id AS "userId", cp.position, floor(extract(epoch FROM s.created_at - c.starts_at) / 60)::int AS minute, j.verdict,
            coalesce(j.failed_test <= j.samples, false) AS "onSample",
            EXISTS (SELECT 1 FROM judgings WHERE submission_id = s.id AND status <> 'done') AS unfinished,
            s.created_at >= c.ends_at - c.freeze_minutes * interval '1 minute' AS late
     FROM contests c JOIN submissions s ON s.contest_id = c.id
     JOIN contest_problems cp ON cp.contest_id = c.id AND cp.problem_id = s.problem_id ${CURRENT}
     WHERE c.id = $1 AND ($2::bigint IS NULL OR s.user_id = $2) ORDER BY s.id`, [id, userId],
  )).rows;

  const peopleOf = async (id: string) => (await db.query<{ id: string; name: string; email: string }>(
    `SELECT u.id, coalesce(u.name, 'No name') AS name, u.email FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.contest_id = $1`, [id],
  )).rows;

  // Hundreds of people ask for the same leaderboard every few seconds, so it is worked out once for all of them.
  const boards = new Map<string, { until: number; body: Promise<string> }>();
  function board(id: string, hideLate: boolean) {
    const key = `${id} ${hideLate}`;
    const known = boards.get(key);
    if (known && known.until > Date.now()) return known.body;
    for (const [k, b] of boards) if (b.until <= Date.now()) boards.delete(k);
    const body = Promise.all([peopleOf(id), attemptsOf(id), problemsOf(id)]).then(([people, attempts, problems]) => JSON.stringify({
      frozen: hideLate,
      judging: attempts.filter((a) => a.unfinished && !(hideLate && a.late)).length,
      problems: problems.map(({ position, title }) => ({ position, title })),
      rows: standings(people, attempts, problems.length, hideLate),
    }));
    boards.set(key, { until: Date.now() + BOARD_SECONDS * 1000, body });
    body.catch(() => boards.delete(key));
    return body;
  }

  router.get('/', async (req, res) => {
    const { page } = z.object({ page: Page }).parse(req.query);
    const { rows } = await db.query(
      `SELECT id, title, starts_at AS "startsAt", ends_at AS "endsAt", now(), count(*) OVER ()::int AS total,
              EXISTS (SELECT 1 FROM registrations WHERE contest_id = c.id AND user_id = $1) AS registered
       FROM contests c ORDER BY starts_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [(res.locals.user as User | undefined)?.id ?? null, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    res.json({ contests: rows.map(({ total, ...c }) => c), total: rows[0]?.total ?? 0, pageSize: PAGE_SIZE });
  });

  router.get('/:id', async (req, res) => {
    const c = await find(req, res);
    const user = res.locals.user as User | undefined;
    const [problems, attempts, questions, failed] = await Promise.all([
      seesProblems(c, res) ? problemsOf(c.id) : null,
      user && c.registered ? attemptsOf(c.id, user.id) : [],
      db.query(
        `SELECT q.id, cp.position, q.question, q.answer, q.public, q.created_at AS "createdAt", q.answered_at AS "answeredAt",
                q.user_id = $2 AS mine, CASE WHEN $3 THEN u.name END AS name
         FROM questions q JOIN users u ON u.id = q.user_id
         LEFT JOIN contest_problems cp ON cp.contest_id = q.contest_id AND cp.problem_id = q.problem_id
         WHERE q.contest_id = $1 AND ($3 OR q.user_id = $2 OR (q.public AND ($4 OR q.problem_id IS NULL))) ORDER BY q.id DESC LIMIT 200`,
        [c.id, user?.id ?? null, manages(res), seesProblems(c, res)],
      ).then((r) => r.rows),
      // After a failed rejudge the old verdict still counts, so the organiser has to hear about it
      manages(res) ? db.query(
        `SELECT count(*)::int AS n FROM submissions s WHERE contest_id = $1 AND
           (SELECT verdict FROM judgings WHERE submission_id = s.id ORDER BY id DESC LIMIT 1) = 'judge_error'`, [c.id]).then((r) => r.rows[0].n as number) : undefined,
    ]);
    const mine = standings([{ id: user?.id ?? '', name: '' }], attempts, problems?.length ?? 0, false)[0]!.cells;
    res.json({
      ...c, canManage: manages(res), questions, failed,
      problems: problems?.map((p, i) => ({ ...p, checked: manages(res) ? p.checked : undefined, ...mine[i] })) ?? null,
    });
  });

  router.get('/:id/problems/:position', async (req, res) => {
    const c = await find(req, res);
    const position = Position.parse(req.params.position);
    if (!seesProblems(c, res)) throw new HttpError(403, 'NOT_OPEN', c.phase === 'before' ? 'The contest has not started' : 'Join the contest to see its problems');
    const user = res.locals.user as User | undefined;
    const found = (await problemsOf(c.id))[position - 1];
    if (!found) throw new HttpError(404, 'NOT_FOUND', 'No such problem');
    const [problem, drafts] = await Promise.all([
      shownProblem(db, user, found.slug, true),
      db.query(`SELECT language, source FROM drafts d JOIN problems p ON p.id = d.problem_id WHERE d.contest_id = $1 AND d.user_id = $2 AND p.slug = $3`,
        [c.id, user?.id ?? null, found.slug]),
    ]);
    res.json({ ...problem, drafts: Object.fromEntries(drafts.rows.map((d) => [d.language, d.source])) });
  });

  // By the problem's name, because an organiser may change the order while someone types
  router.put('/:id/drafts', requireUser(), async (req, res) => {
    const { problem, language, source } = z.strictObject({ problem: z.string().max(100), language: Language, source: text(65_536) }).parse(req.body);
    const { rowCount } = await db.query(
      `INSERT INTO drafts SELECT c.id, r.user_id, cp.problem_id, $4, $5
       FROM contests c JOIN registrations r ON r.contest_id = c.id AND r.user_id = $2
       JOIN contest_problems cp ON cp.contest_id = c.id JOIN problems p ON p.id = cp.problem_id
       WHERE c.id = $1 AND p.slug = $3 AND now() >= c.starts_at AND now() < c.ends_at
       ON CONFLICT (contest_id, user_id, problem_id, language) DO UPDATE SET source = excluded.source`,
      [Id.parse(req.params.id), userOf(res).id, problem, language, source],
    );
    if (!rowCount) throw new HttpError(409, 'NOT_RUNNING', 'The contest is not running, or you have not joined it');
    res.sendStatus(204);
  });

  router.post('/:id/register', requireUser(), async (req, res) => {
    const c = await find(req, res);
    const user = userOf(res);
    if (user.role === 'organiser') throw new HttpError(403, 'ORGANISER', 'Organisers see the problems early, so they cannot take part');
    if (c.phase === 'over') throw new HttpError(409, 'OVER', 'This contest is over');
    if (!user.name) throw new HttpError(422, 'NAME_NEEDED', 'Add your name first. The leaderboard shows it.');
    await db.query('INSERT INTO registrations (contest_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, user.id]);
    res.sendStatus(204);
  });

  router.get('/:id/board', requireUser(), async (req, res) => {
    const c = await find(req, res);
    if (c.phase === 'before' && !manages(res)) throw new HttpError(409, 'NOT_STARTED', 'The leaderboard opens when the contest starts');
    const everything = manages(res) && req.query.everything === '1';
    // The browser may keep it, but asks each time. An unchanged leaderboard then costs a few bytes.
    res.set('Cache-Control', 'private, no-cache').type('json').send(await board(c.id, c.frozen && !everything));
  });

  const perPerson = limiter(10, 10);
  router.post('/:id/questions', requireUser(), async (req, res) => {
    const q = z.strictObject({ text: text(1000).trim().min(1), position: Position.nullable() }).parse(req.body);
    const key = Key.parse(req.get('idempotency-key'));
    const c = await find(req, res);
    const announcement = manages(res);
    if (!announcement && (!c.registered || c.phase === 'over')) throw new HttpError(403, 'NOT_OPEN', 'Only people in a contest can ask, until it ends');
    if (!announcement) perPerson(userOf(res).id);
    const problem = seesProblems(c, res) ? q.position : null;
    await db.query(
      `INSERT INTO questions (contest_id, user_id, problem_id, question, answer, answered_at, public, idempotency_key)
       SELECT $1, $2, (SELECT problem_id FROM contest_problems WHERE contest_id = $1 AND position = $3),
              CASE WHEN $5 THEN NULL ELSE $4 END, CASE WHEN $5 THEN $4 END, CASE WHEN $5 THEN now() END, $5, $6
       ON CONFLICT (user_id, idempotency_key) DO NOTHING`,
      [c.id, userOf(res).id, problem, q.text, announcement, key],
    );
    res.sendStatus(204);
  });
  router.patch('/:id/questions/:question', organiser, async (req, res) => {
    const a = z.strictObject({ answer: text(2000).trim().min(1), public: z.boolean() }).parse(req.body);
    const { rowCount } = await db.query('UPDATE questions SET answer = $3, public = $4, answered_at = now() WHERE contest_id = $1 AND id = $2',
      [Id.parse(req.params.id), Id.parse(req.params.question), a.answer, a.public]);
    if (!rowCount) throw new HttpError(404, 'NOT_FOUND', 'No such question');
    res.sendStatus(204);
  });

  /** Creates a contest, or changes one when `id` is given. */
  const save = (id: string | null, input: unknown, key?: string) => {
    const c = Contest.parse(input);
    return transaction(db, async (q) => {
      const old = id === null ? null : (await q.query(
        `SELECT *, now() >= starts_at AS started, ends_at - freeze_minutes * interval '1 minute' AS freezes_at,
                freeze_minutes > 0 AND NOT revealed AND now() >= ends_at - freeze_minutes * interval '1 minute' AS frozen
         FROM contests WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (id !== null && !old) throw notFound();
      if (!old && Date.parse(c.endsAt) <= Date.now()) throw new HttpError(422, 'IN_THE_PAST', 'The contest would already be over');
      if (old?.started && old.starts_at.getTime() !== Date.parse(c.startsAt)) {
        throw new HttpError(409, 'STARTED', 'The contest has started, so its start cannot change');
      }
      // Extending a frozen contest must not move the freeze forward, or hidden results would show. 0 still ends it.
      const freeze = old?.frozen && c.freezeMinutes
        ? Math.max(c.freezeMinutes, Math.ceil((Date.parse(c.endsAt) - old.freezes_at.getTime()) / 60_000)) : c.freezeMinutes;
      const values = [c.title, c.description, c.startsAt, c.endsAt, freeze];
      const { rows: [saved] } = old
        ? await q.query('UPDATE contests SET title = $2, description = $3, starts_at = $4, ends_at = $5, freeze_minutes = $6 WHERE id = $1 RETURNING id', [id, ...values])
        : await q.query('INSERT INTO contests (title, description, starts_at, ends_at, freeze_minutes, idempotency_key) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id', [...values, key]);
      if (!saved) return (await q.query('SELECT id FROM contests WHERE idempotency_key = $1', [key])).rows[0].id as string; // a retry

      // A problem that is already in the contest may be under repair, so only a new one must be ready
      const { rows: problems } = await q.query<{ id: string; slug: string; ready: boolean; elsewhere: boolean }>(
        `SELECT p.id, p.slug, (p.published OR ${CHECKED} OR EXISTS (SELECT 1 FROM contest_problems WHERE contest_id = $2 AND problem_id = p.id)) AS ready,
                EXISTS (SELECT 1 FROM contest_problems cp JOIN contests o ON o.id = cp.contest_id WHERE cp.problem_id = p.id AND o.id <> $2 AND o.ends_at > now()) AS elsewhere
         FROM problems p WHERE p.slug = ANY($1)`, [c.problems, saved.id]);
      const ids = c.problems.map((slug) => {
        const p = problems.find((x) => x.slug === slug);
        if (!p) throw new HttpError(422, 'UNKNOWN_PROBLEM', `There is no problem called "${slug}"`);
        if (!p.ready) throw new HttpError(422, 'NOT_CHECKED', `The reference solution of "${slug}" must pass first`);
        // People in both contests could try it in one and score in the other
        if (p.elsewhere) throw new HttpError(422, 'IN_ANOTHER_CONTEST', `"${slug}" is in another contest that has not ended`);
        return p.id;
      });
      const { rowCount } = await q.query('SELECT 1 FROM submissions WHERE contest_id = $1 AND problem_id <> ALL($2) LIMIT 1', [saved.id, ids]);
      if (rowCount) throw new HttpError(409, 'HAS_SUBMISSIONS', 'People have submitted to a problem you removed, so it must stay');
      await q.query('DELETE FROM contest_problems WHERE contest_id = $1', [saved.id]);
      await q.query('INSERT INTO contest_problems SELECT $1, n, p FROM unnest($2::bigint[]) WITH ORDINALITY AS x(p, n)', [saved.id, ids]);
      return saved.id as string;
    });
  };
  router.post('/', organiser, async (req, res) => {
    res.status(201).json({ id: await save(null, req.body, Key.parse(req.get('idempotency-key'))) });
  });
  router.put('/:id', organiser, async (req, res) => {
    await save(Id.parse(req.params.id), req.body);
    boards.clear();
    res.sendStatus(204);
  });
  router.delete('/:id', organiser, async (req, res) => {
    const id = Id.parse(req.params.id);
    const { rowCount } = await db.query('DELETE FROM contests c WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM registrations WHERE contest_id = c.id)', [id]);
    if (!rowCount) throw new HttpError(409, 'IN_USE', 'People have joined this contest, so it cannot be deleted');
    res.sendStatus(204);
  });

  /** Final results must not miss a verdict that is still on its way. */
  async function settled(id: string) {
    const waiting = (await attemptsOf(id)).filter((a) => a.unfinished).length;
    if (waiting) throw new HttpError(409, 'STILL_JUDGING', `Wait until everything is judged. Still to do: ${waiting}`);
  }

  /** Ends the freeze for everyone. */
  router.post('/:id/reveal', organiser, async (req, res) => {
    await settled(Id.parse(req.params.id));
    const { rowCount } = await db.query('UPDATE contests SET revealed = true WHERE id = $1 AND now() >= ends_at', [Id.parse(req.params.id)]);
    if (!rowCount) throw new HttpError(409, 'NOT_OVER', 'Wait until the contest is over');
    boards.clear();
    res.sendStatus(204);
  });

  /** Judges a problem's submissions again. Until a new verdict arrives, the old one counts. */
  router.post('/:id/problems/:position/rejudge', organiser, async (req, res) => {
    const problem = (await problemsOf(Id.parse(req.params.id)))[Position.parse(req.params.position) - 1];
    if (!problem) throw new HttpError(404, 'NOT_FOUND', 'No such problem');
    if (!problem.checked) throw new HttpError(409, 'NOT_CHECKED', 'The reference solution must pass the new tests first');
    const count = await transaction(db, async (q) => {
      await q.query('SELECT 1 FROM contests WHERE id = $1 FOR UPDATE', [req.params.id]); // two clicks queue it once
      // One that is still waiting will use the new tests anyway
      return (await q.query(
        `INSERT INTO judgings (submission_id, priority)
         SELECT s.id, 2 FROM submissions s JOIN problems p ON p.id = s.problem_id
         WHERE s.contest_id = $1 AND p.slug = $2 AND NOT EXISTS (SELECT 1 FROM judgings WHERE submission_id = s.id AND status = 'queued')
         ORDER BY s.id`, [req.params.id, problem.slug])).rowCount;
    });
    res.status(202).json({ count });
  });

  router.get('/:id/results.csv', organiser, async (req, res) => {
    const c = await find(req, res);
    if (c.phase === 'over') await settled(c.id);
    const [people, attempts, problems] = await Promise.all([peopleOf(c.id), attemptsOf(c.id), problemsOf(c.id)]);
    const emails = new Map(people.map((p) => [p.id, p.email]));
    // A spreadsheet would run a name that starts like a formula
    const cell = (v: string | number) => `"${String(v).replace(/^(?=[=+\-@\t\r])/, "'").replaceAll('"', '""')}"`;
    const lines = [
      ['Rank', 'Name', 'Email', 'Solved', 'Penalty', ...problems.flatMap((p) => [`${p.title}: minute solved`, `${p.title}: wrong attempts`])],
      ...standings(people, attempts, problems.length, false).map((r) =>
        [r.rank, r.name, emails.get(r.id)!, r.solved, r.penalty, ...r.cells.flatMap((x) => [x.minute ?? '', x.tries])]),
    ];
    // The mark at the start makes Excel read names in every script
    res.attachment(`contest-${c.id}.csv`).type('text/csv').send(`\uFEFF${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`);
  });
  return router;
}
