import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { claim, finish, getSubmission, NewSubmission, renew, Result, submit } from './judging.ts';

export type Config = { apiToken: string; judgeToken: string; leaseSeconds: number };

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const Id = z.string().regex(/^[1-9]\d{0,17}$/, 'must be a number');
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
      time: new Date().toISOString(), requestId: id, method: req.method, path: req.originalUrl,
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
  const app = express().disable('x-powered-by').use(log);

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  // Until accounts arrive in phase 2, only holders of the API token can submit.
  const submissions = express.Router().use(requireToken(config.apiToken), express.json({ limit: '300kb' }));
  submissions.post('/', async (req, res) => {
    const key = z.uuid('Idempotency-Key must be a UUID').parse(req.get('idempotency-key'));
    const result = await submit(db, key, NewSubmission.parse(req.body));
    if (result === 'unknown_problem') throw new HttpError(404, 'NOT_FOUND', 'No such problem');
    if (result === 'key_reused') throw new HttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was used for a different submission');
    res.status(202).json(result);
  });
  submissions.get('/:id', async (req, res) => {
    const submission = await getSubmission(db, Id.parse(req.params.id));
    if (!submission) throw new HttpError(404, 'NOT_FOUND', 'No such submission');
    res.json(submission);
  });
  app.use('/api/submissions', submissions);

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

  app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'No such page'); });
  app.use(onError);
  return app;
}
