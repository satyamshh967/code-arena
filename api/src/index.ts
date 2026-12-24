import nodemailer from 'nodemailer';
import pg from 'pg';
import { z } from 'zod';
import { createApp } from './app.ts';
import { migrate } from './db.ts';

// No fallbacks for secrets: a missing one stops the server here.
const env = z.object({
  DATABASE_URL: z.string().min(1),
  JUDGE_TOKEN: z.string().min(32),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }).transform((u) => new URL(u).origin),
  ORGANISER_EMAIL: z.email().toLowerCase(),
  SMTP_URL: z.string().min(1),
  MAIL_FROM: z.string().min(1),
  // Both or neither. Compose passes an empty string for a missing value.
  GITHUB_CLIENT_ID: z.string().default(''),
  GITHUB_CLIENT_SECRET: z.string().default(''),
  WEB_DIR: z.string().optional(),
  LEASE_SECONDS: z.coerce.number().int().min(2).default(30),
  PORT: z.coerce.number().int().default(4000),
}).refine((e) => !e.GITHUB_CLIENT_ID === !e.GITHUB_CLIENT_SECRET, 'Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or neither')
  .parse(process.env);

// Without these limits, requests hang for minutes when the database cannot be reached.
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 10_000 });
pool.on('error', (err) => console.error(JSON.stringify({ time: new Date().toISOString(), error: err.message })));
await migrate(pool);

const mail = nodemailer.createTransport(env.SMTP_URL, { from: env.MAIL_FROM });
const app = createApp(pool, {
  judgeToken: env.JUDGE_TOKEN, leaseSeconds: env.LEASE_SECONDS, publicUrl: env.PUBLIC_URL, organiserEmail: env.ORGANISER_EMAIL, webDir: env.WEB_DIR,
  sendMail: (to, subject, text) => mail.sendMail({ to, subject, text }),
  github: env.GITHUB_CLIENT_ID ? {
    clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET, url: 'https://github.com', apiUrl: 'https://api.github.com',
  } : undefined,
});
const server = app.listen(env.PORT, (err) => {
  if (err) throw err;
  console.log(JSON.stringify({ time: new Date().toISOString(), message: `listening on ${env.PORT}` }));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => void pool.end()));
}
