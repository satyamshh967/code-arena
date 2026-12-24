import pg from 'pg';
import { z } from 'zod';
import { createApp } from './app.ts';
import { migrate } from './db.ts';

// No fallbacks for secrets: a missing one stops the server here.
const env = z.object({
  DATABASE_URL: z.string().min(1),
  API_TOKEN: z.string().min(32),
  JUDGE_TOKEN: z.string().min(32),
  LEASE_SECONDS: z.coerce.number().int().min(2).default(30),
  PORT: z.coerce.number().int().default(4000),
}).parse(process.env);

// Without these limits, requests hang for minutes when the database cannot be reached.
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 10_000 });
pool.on('error', (err) => console.error(JSON.stringify({ time: new Date().toISOString(), error: err.message })));
await migrate(pool);

const app = createApp(pool, { apiToken: env.API_TOKEN, judgeToken: env.JUDGE_TOKEN, leaseSeconds: env.LEASE_SECONDS });
const server = app.listen(env.PORT, (err) => {
  if (err) throw err;
  console.log(JSON.stringify({ time: new Date().toISOString(), message: `listening on ${env.PORT}` }));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => void pool.end()));
}
