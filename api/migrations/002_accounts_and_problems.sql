CREATE TABLE users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  github_id BIGINT UNIQUE,
  name TEXT CHECK (length(name) BETWEEN 1 AND 50),
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'setter', 'organiser')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Only hashes are stored, so a copy of the database cannot be used to sign in.
CREATE TABLE sessions (
  token_hash BYTEA PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_user_id ON sessions (user_id);
CREATE INDEX sessions_expires_at ON sessions (expires_at);

CREATE TABLE login_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  code_hash BYTEA NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX login_codes_expires_at ON login_codes (expires_at);

-- Submissions made before accounts existed keep no owner, so nobody can open them.
ALTER TABLE submissions ADD COLUMN user_id BIGINT REFERENCES users(id);
ALTER TABLE submissions DROP CONSTRAINT submissions_idempotency_key_key;
ALTER TABLE submissions ADD CONSTRAINT submissions_user_key UNIQUE (user_id, idempotency_key);
CREATE INDEX submissions_user_problem ON submissions (user_id, problem_id, id DESC);

ALTER TABLE problems
  ADD COLUMN title TEXT NOT NULL DEFAULT 'Untitled' CHECK (length(title) BETWEEN 1 AND 120),
  ADD COLUMN statement TEXT NOT NULL DEFAULT '' CHECK (length(statement) <= 100000),
  ADD COLUMN author_id BIGINT REFERENCES users(id),
  ADD COLUMN published BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN reference_language TEXT NOT NULL DEFAULT 'python'
    CHECK (reference_language IN ('python', 'javascript', 'cpp', 'java')),
  ADD COLUMN reference_source TEXT NOT NULL DEFAULT '' CHECK (length(reference_source) <= 65536),
  -- The submission that ran the reference solution. Every edit clears it, so it always covers the current tests.
  ADD COLUMN check_id BIGINT REFERENCES submissions(id) ON DELETE SET NULL;
CREATE INDEX problems_author_id ON problems (author_id);
CREATE INDEX problems_check_id ON problems (check_id);

ALTER TABLE problem_tests ADD COLUMN sample BOOLEAN NOT NULL DEFAULT false;
