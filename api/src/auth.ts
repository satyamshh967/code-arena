import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import express, { type RequestHandler, type Response } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { HttpError, Id, limiter, Page, PAGE_SIZE, requireUser, type User, userOf } from './http.ts';

export type AuthConfig = {
  /** The address people open. Cookies and GitHub's return address depend on it. */
  publicUrl: string;
  /** This person becomes an organiser when they sign in, and gives other people their roles. */
  organiserEmail: string;
  sendMail: (to: string, subject: string, text: string) => Promise<unknown>;
  github?: { clientId: string; clientSecret: string; url: string; apiUrl: string };
};

const SESSION_DAYS = 30;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const Name = z.string().trim().min(1).max(50).regex(/^\P{C}*$/u, 'must be plain text');
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const cookie = (header: string | undefined, name: string) =>
  header?.split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

/** Finds who is asking. It never refuses: routes decide with `requireUser`. */
export const loadUser = (db: pg.Pool): RequestHandler => async (req, res, next) => {
  const token = cookie(req.headers.cookie, 'session');
  if (token) {
    const { rows } = await db.query<User>(
      `SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    res.locals.user = rows[0];
  }
  next();
};

export function authRoutes(db: pg.Pool, config: AuthConfig) {
  const router = express.Router();
  const options = { httpOnly: true, sameSite: 'lax', secure: config.publicUrl.startsWith('https:'), path: '/' } as const;
  // A whole college can share one address, so the limit per address is high.
  // shortcut: behind a proxy every request has the proxy's address, set Express's "trust proxy" when deploying
  const perAddress = limiter(300, 60);
  // Asking from one place cannot stop the owner of an address from asking somewhere else
  const perEmailHere = limiter(5, 15);
  const perEmail = limiter(20, 15);

  async function signIn(res: Response, email: string, github?: { id: number; name: string }) {
    const role = email === config.organiserEmail ? 'organiser' : null;
    // Someone who changed their address at GitHub is still the same person
    const known = github && (await db.query<{ id: string }>('SELECT id FROM users WHERE github_id = $1', [github.id])).rows[0];
    const { id } = known ?? (await db.query<{ id: string }>(
      `INSERT INTO users (email, github_id, name, role) VALUES ($1, $2, $3, coalesce($4, 'student'))
       ON CONFLICT (email) DO UPDATE SET github_id = coalesce(excluded.github_id, users.github_id),
         name = coalesce(users.name, excluded.name), role = coalesce($4, users.role)
       RETURNING id`,
      [email, github?.id ?? null, github?.name ?? null, role],
    )).rows[0]!;
    const token = randomBytes(32).toString('base64url');
    await db.query(`INSERT INTO sessions VALUES ($1, $2, now() + $3 * interval '1 day')`, [sha256(token), id, SESSION_DAYS]);
    await db.query('DELETE FROM sessions WHERE expires_at < now()');
    res.cookie('session', token, { ...options, maxAge: SESSION_DAYS * 86_400_000 });
  }

  router.get('/me', (_req, res) => {
    res.json({ user: res.locals.user ?? null, github: Boolean(config.github) });
  });
  router.patch('/me', requireUser(), async (req, res) => {
    const { name } = z.strictObject({ name: Name }).parse(req.body);
    await db.query('UPDATE users SET name = $2 WHERE id = $1', [userOf(res).id, name]);
    res.sendStatus(204);
  });

  router.post('/auth/email', async (req, res) => {
    const { email } = z.strictObject({ email: Email }).parse(req.body);
    perEmailHere(`${req.ip} ${email}`);
    perEmail(email);
    perAddress(req.ip ?? '');
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    await db.query('DELETE FROM login_codes WHERE expires_at < now()');
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO login_codes (email, code_hash, expires_at) VALUES ($1, $2, now() + $3 * interval '1 minute') RETURNING id`,
      [email, sha256(code), CODE_MINUTES],
    );
    try {
      await config.sendMail(email, `${code} is your CodeArena code`,
        `Your CodeArena sign-in code is ${code}\n\nIt works for ${CODE_MINUTES} minutes. If you did not ask for it, ignore this email.`);
    } catch (err) {
      console.error(JSON.stringify({ time: new Date().toISOString(), requestId: res.locals.requestId, error: String(err) }));
      throw new HttpError(502, 'EMAIL_FAILED', 'We could not send the email. Try again in a minute.');
    }
    res.status(202).json(rows[0]);
  });

  router.post('/auth/email/verify', async (req, res) => {
    const { id, code } = z.strictObject({ id: z.uuid(), code: z.string().trim().regex(/^\d{8}$/, 'must be 8 digits') }).parse(req.body);
    // The try is counted before the code is compared, so parallel guesses gain nothing
    const { rows } = await db.query<{ email: string; code_hash: Buffer }>(
      `UPDATE login_codes SET attempts = attempts + 1 WHERE id = $1 AND expires_at > now() AND attempts < $2
       RETURNING email, code_hash`,
      [id, CODE_TRIES],
    );
    const right = rows[0] && timingSafeEqual(rows[0].code_hash, sha256(code));
    if (!right || !(await db.query('DELETE FROM login_codes WHERE id = $1', [id])).rowCount) {
      throw new HttpError(422, 'WRONG_CODE', 'That code is wrong or too old. Check it, or ask for a new one.');
    }
    await signIn(res, rows[0]!.email);
    res.sendStatus(204);
  });

  router.post('/auth/signout', async (req, res) => {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(cookie(req.headers.cookie, 'session') ?? '')]);
    res.clearCookie('session', options);
    res.sendStatus(204);
  });

  if (config.github) {
    const { clientId, clientSecret, url, apiUrl } = config.github;
    const redirect_uri = `${config.publicUrl}/api/auth/github/callback`;
    router.get('/auth/github', (_req, res) => {
      const state = randomBytes(32).toString('base64url');
      res.cookie('github_state', state, { ...options, maxAge: 600_000 });
      res.redirect(`${url}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri, state, scope: 'user:email' })}`);
    });
    router.get('/auth/github/callback', async (req, res) => {
      const state = cookie(req.headers.cookie, 'github_state');
      res.clearCookie('github_state', options);
      const ask = async (address: string, init: RequestInit) => {
        const r = await fetch(address, { ...init, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(`${address} answered ${r.status}`);
        return r.json();
      };
      try {
        const query = z.object({ code: z.string().min(1), state: z.string().min(1) }).parse(req.query);
        // Without this, someone could make you sign in to their account without noticing
        if (!state || !timingSafeEqual(sha256(state), sha256(query.state))) throw new Error('the state does not match');
        const { access_token } = z.object({ access_token: z.string() }).parse(await ask(`${url}/login/oauth/access_token`, {
          method: 'POST', headers: { Accept: 'application/json' },
          body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: query.code, redirect_uri }),
        }));
        const headers = { Authorization: `Bearer ${access_token}`, 'User-Agent': 'code-arena' };
        const [profile, emails] = await Promise.all([ask(`${apiUrl}/user`, { headers }), ask(`${apiUrl}/user/emails`, { headers })]);
        const { id, login, name } = z.object({ id: z.int(), login: z.string(), name: z.string().nullable() }).parse(profile);
        // An unverified address could belong to someone else
        const email = z.array(z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() })).parse(emails)
          .find((e) => e.primary && e.verified)?.email;
        await signIn(res, Email.parse(email), { id, name: Name.safeParse(name).data ?? login });
        res.redirect(`${config.publicUrl}/`);
      } catch (err) {
        console.error(JSON.stringify({ time: new Date().toISOString(), requestId: res.locals.requestId, error: String(err) }));
        res.redirect(`${config.publicUrl}/signin?error=github`);
      }
    });
  }

  router.get('/users', requireUser('organiser'), async (req, res) => {
    const { page, search } = z.object({ page: Page, search: z.string().max(100).default('') }).parse(req.query);
    const { rows } = await db.query(
      `SELECT id, email, name, role, count(*) OVER ()::int AS total FROM users
       WHERE strpos(email, lower($1)) > 0 OR strpos(lower(name), lower($1)) > 0 ORDER BY id LIMIT $2 OFFSET $3`,
      [search, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    res.json({ users: rows.map(({ total, ...user }) => user), total: rows[0]?.total ?? 0, pageSize: PAGE_SIZE });
  });
  router.patch('/users/:id', requireUser('organiser'), async (req, res) => {
    const id = Id.parse(req.params.id);
    const { role } = z.strictObject({ role: z.enum(['student', 'setter', 'organiser']) }).parse(req.body);
    // Otherwise the last organiser could lock everyone out
    if (id === userOf(res).id) throw new HttpError(409, 'OWN_ROLE', 'You cannot change your own role');
    const { rowCount } = await db.query('UPDATE users SET role = $2 WHERE id = $1', [id, role]);
    if (!rowCount) throw new HttpError(404, 'NOT_FOUND', 'No such person');
    res.sendStatus(204);
  });
  return router;
}
