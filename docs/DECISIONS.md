# Decisions

One section per phase: the choice, the alternatives, why, and what would break at 100 times the load.
"The load" means the target of 300 people in one contest.

## Phase 0

### 1. No sandbox, no execution

- **Choice:** if Docker is not available, a run fails with a clear error, in every environment.
- **Alternatives:** run on the host only in development, or behind a setting.
- **Why:** a setting can be wrong in production. Code that does not exist cannot be switched on.
- **Cost:** developers need Docker to run code.
- **At 100x:** nothing changes. This is about safety, not load.

### 2. No deny-list

- **Choice:** check only that the code is text, is not too long, and is in a supported language.
- **Alternatives:** keep the patterns as an extra layer, or parse the code properly.
- **Why:** the patterns blocked `import sys`, which many correct solutions need, and were easy to get
  around. Their presence also made the sandbox look safer than it was.
- **At 100x:** nothing changes.

### 3. Postgres as the job queue, instead of Redis Streams

Planned for phase 1. Not built yet.

- **Choice:** a submission row is also the queue entry. The judge claims work through the API.
- **Alternatives:** Redis Streams with consumer groups, or keeping BullMQ.
- **Why:** one transaction saves and queues a submission, so a crash cannot lose it in between. The
  judge machine runs hostile code, and this way it holds no database or Redis password.
- **Cost:** polling adds a short delay, and Postgres does more work.
- **At 100x:** claiming jobs would compete with contest reads and writes in the same database. That is
  the point to move the queue to its own system, and to add the outbox that Streams needs.

### 4. One recorded verdict per judging

Planned for phase 1. Not built yet.

- **Choice:** promise that each judging records one verdict, not that code runs only once.
- **Alternatives:** claim exactly-once execution.
- **Why:** a worker can die after running the code and before reporting it, so nobody can promise that.
  An attempt number lets the API refuse a late result.
- **At 100x:** still holds. More crashes only mean more repeated work.

### 5. A new repository that keeps collab-code's history

- **Choice:** start from collab-code's commits, and rewrite parts phase by phase.
- **Alternatives:** an empty repository, or merging both projects with their histories.
- **Why:** the shared editor is reused and its history explains it. Almost no smart-interview code is
  reused, so its history would only add noise.
- **At 100x:** does not apply.
