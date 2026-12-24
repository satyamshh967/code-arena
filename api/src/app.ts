import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import compression from 'compression';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { type AuthConfig, authRoutes, loadUser } from './auth.ts';
import { body, HttpError, Id, limiter, requireUser, userOf } from './http.ts';
import { claim, finish, getSubmission, listSubmissions, NewSubmission, renew, Result, submit } from './judging.ts';
import { contestRoutes } from './contests.ts';
import { problemRoutes } from './problems.ts';

export type Config = AuthConfig & { judgeToken: string; leaseSeconds: number; webDir?: string | undefined };

const sha256 = (s: string) => createHash('sha256').update(s).digest();

const requireToken = (token: string): RequestHandler => (req, _res, next) => {
  if (!timingSafeEqual(sha256(req.get('authorization') ?? ''), sha256(`Bearer ${token}`))) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Missing or wrong token');
  }
  next();
};

const log: RequestHandler = (req, res, next) => {
  const id = randomUUID();
  const start = performance.now();
  res.locals.requestId = id;
  res.set('X-Request-Id', id);
  res.on('finish', () => {
    if (res.statusCode === 204) return; // idle judges poll all day
    console.log(JSON.stringify({
      time: new Date().toISOString(), requestId: id, method: req.method, path: req.originalUrl.split('?')[0],
      status: res.statusCode, ms: Math.round(performance.now() - start),
    }));
  });
  next();
};

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  let e: { status: number; code: string; message: string };
  if (err instanceof HttpError) e = err;
  else if (err instanceof z.ZodError) e = { status: 422, code: 'VALIDATION_ERROR', message: z.prettifyError(err) };
  else if (err.expose) e = { status: err.status, code: 'BAD_REQUEST', message: err.message }; // body parser
  else {
    console.error(JSON.stringify({ time: new Date().toISOString(), requestId: res.locals.requestId, error: err.stack }));
    e = { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong' };
  }
  res.status(e.status).json({ error: { code: e.code, message: e.message } });
};

export function createApp(db: pg.Pool, config: Config) {
  const app = express().disable('x-powered-by').use(log, compression());

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  const judge = express.Router().use(requireToken(config.judgeToken), express.json());
  const lost = () => new HttpError(409, 'LEASE_LOST', 'Another attempt owns this job');
  judge.post('/claims', async (_req, res) => {
    const job = await claim(db, config.leaseSeconds);
    if (job) res.json({ ...job, leaseSeconds: config.leaseSeconds });
    else res.sendStatus(204);
  });
  judge.post('/jobs/:id/lease', async (req, res) => {
    const { attempt } = z.strictObject({ attempt: z.int().positive() }).parse(req.body);
    if (!(await renew(db, Id.parse(req.params.id), attempt, config.leaseSeconds))) throw lost();
    res.sendStatus(204);
  });
  judge.post('/jobs/:id/result', async (req, res) => {
    if (!(await finish(db, Id.parse(req.params.id), Result.parse(req.body)))) throw lost();
    res.sendStatus(204);
  });
  app.use('/api/judge', judge);

  // Everything below is for browsers. Another website must not be able to act for someone who is signed in.
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== new URL(config.publicUrl).origin) throw new HttpError(403, 'WRONG_ORIGIN', 'This request came from another website');
    res.set('Cache-Control', 'no-store');
    next();
  }, loadUser(db));

  // Who is asking is checked before a large body is read
  app.use('/api/problems', (req, res, next) => (req.method === 'GET' ? next() : requireUser('setter', 'organiser')(req, res, next)),
    body('5mb'), problemRoutes(db));

  app.use('/api/contests', (req, res, next) => (req.method === 'GET' ? next() : requireUser()(req, res, next)), body('300kb'), contestRoutes(db));

  const perUser = limiter(20, 1);
  const submissions = express.Router().use(requireUser(), body('300kb'));
  submissions.post('/', async (req, res) => {
    const key = z.uuid('Idempotency-Key must be a UUID').parse(req.get('idempotency-key'));
    const submission = NewSubmission.parse(req.body);
    perUser(userOf(res).id);
    const result = await submit(db, userOf(res).id, key, submission);
    if (result === 'busy') throw new HttpError(429, 'STILL_JUDGING', 'Wait for the verdicts of your last submissions first');
    if (result === 'unknown_problem') throw new HttpError(404, 'NOT_FOUND', 'No such problem');
    if (result === 'closed') {
      throw new HttpError(409, 'CLOSED', submission.contest ? 'This contest is not running, or you cannot take part in it'
        : 'This problem is part of a running contest. You can practise it when the contest is over.');
    }
    if (result === 'key_reused') throw new HttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was used for a different submission');
    res.status(202).json(result);
  });
  submissions.get('/', async (req, res) => {
    const { problem, contest, before } = z.object({ problem: z.string().max(100), contest: Id.optional(), before: Id.optional() }).parse(req.query);
    res.json({ submissions: await listSubmissions(db, userOf(res).id, problem, contest, before) });
  });
  submissions.get('/:id', async (req, res) => {
    const submission = await getSubmission(db, userOf(res), Id.parse(req.params.id));
    if (!submission) throw new HttpError(404, 'NOT_FOUND', 'No such submission');
    res.json(submission);
  });
  app.use('/api/submissions', submissions);

  app.use('/api', body('10kb'), authRoutes(db, config));

  if (config.webDir) {
    const root = config.webDir;
    app.use((_req, res, next) => {
      res.set({
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      });
      next();
    });
    // Built files carry a hash in their name, so they never change
    app.use('/assets', express.static(`${root}/assets`, { immutable: true, maxAge: '1y' }));
    app.use(express.static(root, { index: false }));
    app.get(/^\/(?!(api|assets)(\/|$))/, (_req, res) => res.sendFile('index.html', { root, headers: { 'Cache-Control': 'no-cache' } }));
  }
  app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'No such page'); });
  app.use(onError);
  return app;
}
