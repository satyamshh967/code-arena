-- 500 signed-in people for load tests. Never use it on a real server.
-- psql -v token=<random> -f load/people.sql
WITH u AS (
  INSERT INTO users (email, name) SELECT 'load-' || n || '@example.com', 'Load ' || n FROM generate_series(1, 500) n
  ON CONFLICT (email) DO UPDATE SET name = excluded.name RETURNING id, email
)
INSERT INTO sessions SELECT sha256(convert_to(:'token' || '-' || split_part(split_part(email, '@', 1), '-', 2), 'UTF8')), id, now() + interval '1 day' FROM u;
