# Phase 0: audit and plan

24 December 2026. Status: approved the same day, with the Postgres queue. The findings
below describe the two original repositories, before any fix.

Audited: `collab-code` at `c1ecd1d`, `smart-interview` at `119e6d2`.

## 1. Where the code is

The project folder held only `CLAUDE.md`. collab-code exists in three versions that disagree:

| Version | What it has |
|---|---|
| GitHub `main` | All the known problems |
| GitHub `claude/docker-only-execution` (1 commit, no pull request) | Host runner deleted, tests fixed, CI added |
| Laptop `main` (3 commits, never pushed) | CORS restricted, ports bound to localhost, rooms private, host runner blocked **only in production** |

Merging the last two conflicts in 4 files: `runners/index.js`, `localRunner.js`, `executionQueue.js`
and `sandbox-confinement.test.js`. The laptop version still runs user code on the host in
development, which the brief rules out, so the GitHub branch wins those four.

### Test results

| Run | Result |
|---|---|
| Fresh clone of `main`, no install | 4 of 4 test files fail: `yjs`, `ws`, `bullmq`, `dockerode` not found |
| `claude/docker-only-execution` on this laptop | 40 tests: 30 pass, 0 fail, **10 skipped** (no Docker here) |
| Same branch in GitHub Actions, with Docker | [Passed](https://github.com/satyamshh967/collab-code/actions/runs/51551586272). The workflow sets `REQUIRE_DOCKER`. |

So the test and CI work asked for in phase 0 mostly exists already. It needs merging, not rewriting.

## 2. Audit

### Known problems: confirmed

All the problems in the brief are real on `main`.

### Problems not in the brief

**Security**

1. **smart-interview leaks hidden tests.** `sanitizeEvaluation` hides input and output but keeps the
   `error` field, which contains the program's stderr. Reproduced on the sanitizer: a result from a
   program that copies its input to stderr came back with `"error":"Runtime Error (code 1): [3, 3]\n6"`.
2. **collab-code rooms have no real access control.** The `/yjs` socket never checks that the caller
   joined the room, so a room ID is enough to read and edit.
3. **smart-interview has no login.** Anyone can read any candidate's code and scores by ID.
4. **The execution service holds the Docker socket and shares a network with Redis and the API.**
   Control of that service means control of the host.
5. **The output limit applies too late.** The 512 KB cap is used when logs are read back. Before that,
   Docker writes all the output to the host's disk.
6. The container has no read-only root filesystem.

**Correctness**

7. **The starter code is the answer.** Unmodified Python starters pass every test on all 4 problems.
   JavaScript starters do on 3 of 4.
8. **The fourth fails only on spacing.** JavaScript Two Sum prints `[0,1]`, the test wants `[0, 1]`,
   and a correct answer is marked wrong.
9. **smart-interview's evaluator container cannot start.** Its Dockerfile never compiles the program
   that it then tries to run.
10. Interview time is reported by the browser, and the server believes it.
11. Averages for an empty history are made-up numbers (75, 78, 82, 74, 80).

**Would fail in a real contest**

12. **Rate limits are per IP address: 200 requests per 15 minutes.** A college lab usually shares one
    public address, so 50 students would lock each other out within minutes.
13. Rooms, chat and snapshots live in memory. A restart loses them, and a second server cannot see
    them, so the README's "horizontal scaling" claim is not true.
14. Shared documents are never removed from memory.
15. smart-interview rewrites one JSON file on each save.
16. Only the merged document is stored, not the edit history, so session replay needs new storage.

**Maintenance**

17. Node 20 is used in every image and in CI. Its support ended in April 2026. Use Node 24.
18. The web client uses Create React App, which is deprecated.

### Keep, rewrite, delete

| Part | Verdict | Why |
|---|---|---|
| collab: `yjs/yjsServer.js`, `persistence.js`, and their tests | **Keep**, use in phase 5 | Handles reconnects and stale cursors, and is tested. Needs access checks and Postgres storage. |
| collab: `y-monaco.js` binding, cursor styles | **Keep**, use in phase 5 | Custom cursor fixes. First check whether the official package now covers them. |
| collab: origin check (laptop commit `31e06b2`) | **Keep** | Covers HTTP and both kinds of WebSocket |
| collab: Dockerfiles for runners | **Rewrite** | Pin versions, add C++, drop numpy |
| collab: Docker runner | **Rewrite in Go** | Its limits are a useful reference |
| collab: rooms, chat, snapshots, API | **Rewrite** in TypeScript with Postgres | In memory, no accounts |
| collab: React client | **Rewrite** with Vite | Deprecated tooling, different product |
| collab: `localRunner.js`, `securityPolicy.js` rules, BullMQ code | **Delete** | Unsafe, wrong, or replaced |
| collab: reactions, confetti | **Delete** | Not part of a contest |
| smart: problem format and the 4 problems | **Keep the shape, rewrite the content** | Needs real starters and many more tests |
| smart: splitting public from hidden fields | **Rewrite** | Right idea, but it leaks |
| smart: draft autosave, shortcuts, API error handling | **Rewrite**, using them as reference | Drafts must also be saved on the server |
| smart: C++ evaluator | **Delete** | Windows only, not a sandbox |
| smart: scoring formula | **Delete** | Contests rank by problems solved and penalty |
| smart: NLP service, dashboards, video recorder, sample people | **Delete** | Not in the brief |

smart-interview contributes ideas and a data format. Almost none of its code moves over.

## 3. Changes I recommend to your design

### A. Use Postgres as the job queue instead of Redis Streams

This is the biggest change from the original brief.

With Streams, saving a submission and queueing it are two writes to two systems. A crash between them
loses the submission, so you need an extra table and a process to repair it. Postgres must still
record each verdict only once, so Streams adds work without removing any.

With Postgres, saving the submission **is** queueing it, in one transaction. The judge asks the API
for work over HTTPS and sends the verdict back the same way.

| | Postgres queue | Redis Streams |
|---|---|---|
| Lost submissions | Prevented by one transaction | Needs an outbox and a repair process |
| Crashed worker | Lease expires, job is claimed again | `XAUTOCLAIM`, plus the same check in Postgres |
| Judge machine can reach | One API endpoint | Redis, over the network |
| Services to run and back up | 1 | 2 |
| Where it stops working | Very high job rates, far beyond 300 users | Much later |

The third row matters most: the judge machine runs hostile code, so it should hold no database or
Redis password. Redis is then not needed at all until there is a second API server.

### B. "Never judged twice" needs a precise meaning

No queue can promise that code runs only once: a worker can die after running it and before saying so.
What can be promised, and tested, is **one recorded verdict per judging**. Each claim gets an attempt
number, and a result from an old attempt is refused. A rejudge creates a new judging and keeps the old one.

### C. One container per submission is not enough by itself

Compiling once and running many tests in one container lets test 1 leave behind a process that reads
test 2's input. So:

- Compile in one container, then run in a second one with the program mounted read-only.
- Between tests, kill every process and clear temporary files. If anything survives, replace the container.
- Send inputs one at a time. **Expected outputs never enter the container.**
- Stop reading output at the limit and kill the program. Never write it to Docker's logs.
- Decide "time limit" on CPU time, with a longer wall-clock limit as a backstop. Otherwise a busy
  machine fails correct programs.

### D. Put the judge on its real machine at the end of phase 1

gVisor and the two-machine setup are the riskiest parts, and the plan first tries them in phase 4.
gVisor also changes speed and memory reporting, so time limits tuned without it may be wrong.

### E. Smaller points

- **Rate limit by account.** Use IP limits only for the playground and sign-in, set with a shared
  college address in mind.
- **Run a rehearsal** with about 10 people before the real contest.
- **Email sign-in needs an email provider**, and 50 codes sent at the start of a contest is a risk.
  Students should register beforehand.
- **Start with one API server.** Contest state lives in Postgres, so adding a second later is possible.
- **Do not convert the old server file by file.** Write the new API in TypeScript and bring the Yjs
  code over in phase 5.
- Leave the video call design to phase 5. It may need a paid relay for strict college networks.

## 4. Target design

```mermaid
flowchart LR
  B[Browser] -->|HTTPS, Socket.IO| A[API and realtime<br/>Node, TypeScript]
  A --> P[(PostgreSQL<br/>data and job queue)]
  M[Prometheus, Grafana] --> A
  subgraph J[Judge machine: no inbound ports, no database password]
    W[Go worker] --> C[Compile container]
    W --> R[Run container<br/>gVisor, no network]
  end
  W -->|HTTPS: claim job, renew lease, send verdict| A
  W -->|push metrics| M
```

```
web/      React, Vite, Monaco
api/      Node, TypeScript
judge/    Go worker, runner images, escape tests
load/     k6 scripts
docs/
```

## 5. Steps

**Finish phase 0** (one pull request, one commit per step, in the new `code-arena` repository)

1. Push the 3 laptop commits to their own branch, so they exist somewhere other than one laptop.
2. Merge `claude/docker-only-execution`. Move to Node 24 and pin the workflow's actions to exact commits.
3. Bring over the origin check and private rooms. Stop publishing Redis and the execution port.
4. Remove the deny-list and the tests that expect it, and add a test that `import sys` works.
5. Write `docs/DECISIONS.md`, then the five interview questions.

**Phase 1, in order**

1. Tables for submissions and judgings, and the claim, renew and finish endpoints.
2. Go worker with Python only, end to end.
3. Escape tests, before adding languages.
4. JavaScript, C++, Java, and all six verdicts.
5. Crash tests: kill the worker mid-job, send a late verdict, submit the same thing twice.
6. Move to the real judge machine with gVisor, rerun the escape tests, then run k6.

Phases 2 to 6 stay as you wrote them, apart from the changes in section 3. Each gets its own short plan.

**Judge capacity: not measured yet.** Time to clear a burst = submissions × seconds each ÷ how many run
at once. For example, 300 submissions at an assumed 5 seconds each, 4 at a time, take over 6 minutes.
Phase 1 replaces the assumption with a measurement, and that decides the size of the judge machine.

## 6. Setup needed on this laptop

The laptop is capable: 24 cores, 15.7 GB of memory, 138 GB free. Missing: WSL2, Docker, Go and k6.

1. Run `wsl --install -d Ubuntu` in an administrator PowerShell, then restart.
2. Install Docker, Go, Node 24 and k6 inside Ubuntu.
3. **Keep the repository inside Ubuntu** (`~/codearena`), not in this OneDrive folder. OneDrive would
   sync `node_modules`, and Docker is slow on Windows files.

Until this is done, sandbox work can only be tested in GitHub Actions.

## 7. Not checked

- The web clients were not run or viewed. Verdicts on them come from the code.
- smart-interview's full app was not started. The leak was reproduced on its sanitizer function, using
  the result format from the evaluator's source.
- The network layout of your college is assumed. Check whether its labs share one public address and
  allow WebSockets.
- Hosting prices were not looked up.
