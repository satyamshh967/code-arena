-- One small problem with 10 tests, for trying the judge and for load tests
WITH p AS (
  INSERT INTO problems (slug, time_limit_ms, memory_limit_mb) VALUES ('sum', 1000, 128)
  ON CONFLICT (slug) DO NOTHING RETURNING id
)
INSERT INTO problem_tests SELECT id, n, n || ' ' || n * 7, (n * 8)::text FROM p, generate_series(1, 10) n;
