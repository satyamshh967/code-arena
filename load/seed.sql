-- One small published problem with 2 samples and 8 hidden tests, for a first look and for load tests
WITH p AS (
  INSERT INTO problems (slug, title, statement, published, time_limit_ms, memory_limit_mb) VALUES ('sum', 'Sum of two numbers',
    E'You are given two whole numbers, `a` and `b`. Print their sum.\n\n### Input\n\nOne line with `a` and `b`, separated by a space.\n\n- 1 ≤ `a` ≤ 100\n- 1 ≤ `b` ≤ 1000\n\n### Output\n\nPrint one number: `a + b`.',
    true, 1000, 128)
  ON CONFLICT (slug) DO NOTHING RETURNING id
)
INSERT INTO problem_tests (problem_id, position, input, expected, sample)
SELECT id, n, n || ' ' || n * 7, (n * 8)::text, n <= 2 FROM p, generate_series(1, 10) n;
