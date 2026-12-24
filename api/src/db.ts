import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

/** Apply new migrations in one transaction. The lock makes it safe for several servers to start at once. */
export async function migrate(pool: pg.Pool): Promise<void> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(4242)');
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)');
    const { rows } = await db.query<{ name: string }>('SELECT name FROM migrations');
    const done = new Set(rows.map((r) => r.name));
    for (const name of (await readdir(MIGRATIONS)).sort()) {
      if (done.has(name)) continue;
      await db.query(await readFile(new URL(name, MIGRATIONS), 'utf8'));
      await db.query('INSERT INTO migrations VALUES ($1)', [name]);
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

export async function transaction<T>(db: pg.Pool, work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    c.release();
    return result;
  } catch (err) {
    // A connection that cannot roll back must not be reused: the next save on it would never be committed
    await c.query('ROLLBACK').then(() => c.release(), () => c.release(true));
    throw err;
  }
}
