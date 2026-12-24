import express, { type RequestHandler, type Response } from 'express';
import { z } from 'zod';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type Role = 'student' | 'setter' | 'organiser';
export type User = { id: string; email: string; name: string | null; role: Role };

export const Id = z.string().regex(/^[1-9]\d{0,17}$/, 'must be a number');
export const Key = z.uuid('Idempotency-Key must be a UUID');
export const Page = z.coerce.number().int().min(1).max(10_000).default(1);
export const PAGE_SIZE = 50;
/** Postgres text cannot hold NUL */
export const text = (max: number) => z.string().max(max).refine((s) => !s.includes('\0'), 'must not contain NUL');
export const Language = z.enum(['python', 'javascript', 'cpp', 'java']);

/** The signed-in person. Only for routes behind `requireUser`. */
export const userOf = (res: Response) => res.locals.user as User;

export const requireUser = (...roles: Role[]): RequestHandler => (_req, res, next) => {
  const user = res.locals.user as User | undefined;
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Sign in first');
  if (roles.length && !roles.includes(user.role)) throw new HttpError(403, 'FORBIDDEN', 'Your account cannot do this');
  next();
};

/** Reads a JSON body. A GET has none, and a compressed one could unpack to far more work than it cost to send. */
export function body(limit: string): RequestHandler {
  const parse = express.json({ limit, inflate: false });
  return (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : parse(req, res, next));
}

/** Allows `max` calls per key in each window. */
// shortcut: counts in memory, move them to Postgres when there is a second API server
export function limiter(max: number, minutes: number) {
  const counts = new Map<string, number>();
  let resetAt = 0;
  return (key: string) => {
    if (Date.now() >= resetAt) {
      counts.clear();
      resetAt = Date.now() + minutes * 60_000;
    }
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n > max) throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many tries. Wait a few minutes, then try again.');
  };
}
