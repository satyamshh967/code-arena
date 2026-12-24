CREATE TABLE problems (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  time_limit_ms INTEGER NOT NULL CHECK (time_limit_ms BETWEEN 100 AND 10000),
  memory_limit_mb INTEGER NOT NULL CHECK (memory_limit_mb BETWEEN 16 AND 512)
);

CREATE TABLE problem_tests (
  problem_id BIGINT NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position > 0),
  input TEXT NOT NULL,
  expected TEXT NOT NULL,
  PRIMARY KEY (problem_id, position)
);

CREATE TABLE submissions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idempotency_key UUID NOT NULL UNIQUE,
  problem_id BIGINT NOT NULL REFERENCES problems(id),
  language TEXT NOT NULL CHECK (language IN ('python', 'javascript', 'cpp', 'java')),
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 65536),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX submissions_problem_id ON submissions (problem_id);

-- A judging is also the queue entry. A rejudge adds a new row, so history is kept.
CREATE TABLE judgings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submission_id BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done')),
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  verdict TEXT CHECK (verdict IN ('accepted', 'wrong_answer', 'time_limit', 'memory_limit',
                                  'runtime_error', 'compile_error', 'judge_error')),
  failed_test INTEGER,
  cpu_ms INTEGER,
  memory_kb INTEGER,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CHECK ((status = 'done') = (verdict IS NOT NULL)),
  CHECK ((status = 'running') = (lease_until IS NOT NULL))
);
CREATE INDEX judgings_submission_id ON judgings (submission_id, id DESC);
CREATE INDEX judgings_unfinished ON judgings (id) WHERE status <> 'done';
