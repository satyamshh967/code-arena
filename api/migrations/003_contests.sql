CREATE TABLE contests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  freeze_minutes INTEGER NOT NULL DEFAULT 0 CHECK (freeze_minutes >= 0), -- before the end, 0 is no freeze
  revealed BOOLEAN NOT NULL DEFAULT false,
  idempotency_key UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX contests_starts_at ON contests (starts_at);

CREATE TABLE contest_problems (
  contest_id BIGINT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 26),
  problem_id BIGINT NOT NULL REFERENCES problems(id),
  PRIMARY KEY (contest_id, position),
  UNIQUE (contest_id, problem_id)
);
CREATE INDEX contest_problems_problem_id ON contest_problems (problem_id);

CREATE TABLE registrations (
  contest_id BIGINT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contest_id, user_id)
);
CREATE INDEX registrations_user_id ON registrations (user_id);

-- An announcement has an answer and no question.
CREATE TABLE questions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contest_id BIGINT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id),
  problem_id BIGINT REFERENCES problems(id),
  question TEXT CHECK (length(question) BETWEEN 1 AND 1000),
  answer TEXT CHECK (length(answer) BETWEEN 1 AND 2000),
  public BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ,
  idempotency_key UUID NOT NULL,
  UNIQUE (user_id, idempotency_key),
  CHECK (question IS NOT NULL OR answer IS NOT NULL),
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);
CREATE INDEX questions_contest_id ON questions (contest_id, id DESC);
CREATE INDEX questions_problem_id ON questions (problem_id);

-- Code that is being written in a contest, so someone can move to another computer.
CREATE TABLE drafts (
  contest_id BIGINT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id),
  problem_id BIGINT NOT NULL REFERENCES problems(id),
  language TEXT NOT NULL CHECK (language IN ('python', 'javascript', 'cpp', 'java')),
  source TEXT NOT NULL CHECK (length(source) <= 65536),
  PRIMARY KEY (contest_id, user_id, problem_id, language)
);
CREATE INDEX drafts_user_id ON drafts (user_id);
CREATE INDEX drafts_problem_id ON drafts (problem_id);

-- Empty for practice.
ALTER TABLE submissions ADD COLUMN contest_id BIGINT REFERENCES contests(id);
CREATE INDEX submissions_contest ON submissions (contest_id, problem_id) WHERE contest_id IS NOT NULL;

-- 0 for a contest or a setter's check, 1 for practice, 2 for a rejudge. Lower goes first.
ALTER TABLE judgings ADD COLUMN priority SMALLINT NOT NULL DEFAULT 1 CHECK (priority BETWEEN 0 AND 2);
-- How many samples the problem had when this was judged, so a later edit cannot change an old penalty.
ALTER TABLE judgings ADD COLUMN samples INTEGER;
DROP INDEX judgings_unfinished;
CREATE INDEX judgings_unfinished ON judgings (priority, id) WHERE status <> 'done';
