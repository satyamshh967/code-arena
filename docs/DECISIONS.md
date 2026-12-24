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

- **Choice:** a submission row is also the queue entry. The judge claims work through the API.
- **Alternatives:** Redis Streams with consumer groups, or keeping BullMQ.
- **Why:** one transaction saves and queues a submission, so a crash cannot lose it in between. The
  judge machine runs hostile code, and this way it holds no database or Redis password.
- **Cost:** polling adds a short delay, and Postgres does more work.
- **At 100x:** claiming jobs would compete with contest reads and writes in the same database. That is
  the point to move the queue to its own system, and to add the outbox that Streams needs.

### 4. One recorded verdict per judging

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

## Phase 1

### 6. One container per submission, with two users inside

- **Choice:** compile and run in the same container. User 1001 compiles and owns `/work`. User 1002 runs
  the program, can read `/work`, and can write nowhere.
- **Alternatives:** separate compile and run containers, as the plan said, or a container per test.
- **Why:** starting a container is a large part of judging a small program. The second user gives the
  same protection: a program cannot change its own files or leave anything for the next test.
- **At 100x:** container starts become the main cost. Keep a pool of started containers ready.

### 7. A small runner as process 1, instead of `docker exec`

- **Choice:** our own Go program starts each test, measures it, and kills every other process before it
  answers. As process 1, one `kill(-1)` reaches everything in the container.
- **Alternatives:** `docker exec` per test, or an existing tool such as `isolate`.
- **Why:** `docker exec` cannot measure one program or clean up after it. `isolate` needs more
  privileges, and Judge0's 2024 sandbox escapes came from privileged file handling around it.
- **Cost:** we own this code. The escape tests exist to check it.
- **At 100x:** nothing changes.

### 8. CPU time decides, with a clock as the backstop

- **Choice:** time limit on CPU time, read from the whole container's total. A wall clock limit of
  twice that plus one second catches programs that sleep.
- **Alternatives:** wall clock only.
- **Why:** on a busy judge, a correct program takes longer by the clock but not in CPU time. The same
  code should get the same verdict during the final rush.
- **At 100x:** crowded CPUs still slow programs down through shared caches. Give each slot its own core.

### 9. gVisor, tested next to plain Docker

- **Choice:** production uses gVisor. Every sandbox test runs under both.
- **Alternatives:** plain Docker only, or a virtual machine per submission.
- **Why:** with plain Docker, one Linux kernel bug lets a program out. gVisor puts its own kernel in
  between. Testing both paid off: gVisor adds a writable `/tmp`, crashes at Docker's process limit, and
  reports much more memory for Java. None of that shows up under plain Docker.
- **Cost:** slower starts, and Java and Node need larger memory allowances.
- **At 100x:** the cost per submission stays, so it means more machines.

### 10. A broken judge is never the student's fault

- **Choice:** if judging itself fails, the worker reports nothing. The lease runs out and the job is
  tried again. After three attempts the verdict is "judge error".
- **Alternatives:** report a runtime error straight away.
- **Why:** a wrong verdict costs trust. A submission that kills judges must also not loop for ever.
- **At 100x:** watch the number of judge errors, because each one holds a slot three times.

### 11. Measure the container, not the processes

- **Choice:** time and memory come from the container's own totals, minus what the runner uses.
- **Alternatives:** add up the program's processes, which was the first version.
- **Why:** a security review found two ways around the first version: burn time in children that end before
  anyone looks, or keep data in a file in memory. Both are now tests.
- **Limit:** memory is read every 10 ms, so a shorter peak can be missed. The container's 1 GB cap still holds.
- **At 100x:** nothing changes.
