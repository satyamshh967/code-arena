# CodeArena

A platform for colleges to run live coding contests and mock interviews. **Work in progress:** there
is no live site yet.

It starts from [collab-code](https://github.com/satyamshh967/collab-code), a shared code editor, and
will take ideas from [smart-interview](https://github.com/satyamshh967/smart-interview). The plan is
in [docs/PLAN.md](docs/PLAN.md), and the reasons behind it are in [docs/DECISIONS.md](docs/DECISIONS.md).

## What works today

**Contests**

- The server's clock decides the start and the end. Problems stay hidden until the start, and practising one
  gives no free tries while a contest uses it.
- A leaderboard that updates every few seconds, with penalties, a freeze before the end, and a reveal.
- Code is saved on the server while people type, so they can move to another computer.
- Questions, answers and announcements appear while people are coding.
- After a wrong test is fixed, a problem can be judged again. Results download as a spreadsheet.

**Practice problems**

- Sign in with a code by email, or with GitHub. There are no passwords.
- Solve problems in Python, JavaScript, C++ and Java, on one screen, on a phone or a laptop. When a sample
  fails, you see your output next to the expected one. Your code is kept in the browser.
- Setters write problems in Markdown, with samples and hidden tests. A problem can be published only after
  its reference solution passes every test. Organisers choose who is a setter.
- The judge runs each submission in a locked-down container, optionally with gVisor, and survives being
  killed in the middle of a job. Speed: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

**The older shared editor**, not connected to the above yet

- Several people edit the same file at once, with live cursors (Yjs and Monaco).
- Rooms with chat, snapshots and a shared interview timer.
- Running JavaScript, Python and Java in a Docker container with no network, a non-root user, no
  capabilities, and limits on memory, CPU, processes and time. Without Docker, a run is refused.

## Quickstart

You need Linux (or WSL2 on Windows) with Docker, Go 1.26 and `make`.

```bash
git clone https://github.com/satyamshh967/code-arena.git
cd code-arena
sh setup.sh you@example.com      # creates .env with random secrets; this address becomes the organiser
docker compose up -d --build --wait
docker compose exec -T db psql -qU postgres < load/seed.sql   # one example problem
sh judge/run.sh                  # keeps running; JUDGE_RUNTIME=runsc uses gVisor
```

Open http://localhost:4000 and sign in. No email leaves your computer: read your code at
http://localhost:8025.

To send real email, or to offer GitHub sign-in, add these to `.env` and run `docker compose up -d` again:

| Setting | Value |
|---|---|
| `PUBLIC_URL` | The address people open, such as `https://arena.example.com` |
| `SMTP_URL`, `MAIL_FROM` | Your mail server, such as `smtps://user:password@smtp.example.com`, and the sender |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From a GitHub OAuth app. Its callback is `PUBLIC_URL` plus `/api/auth/github/callback` |

### The older shared editor

```bash
docker compose -f docker/docker-compose.yml --profile runners build
docker compose -f docker/docker-compose.yml up --build
```

Open http://localhost:3000.

## Tests

```bash
npm ci
npm ci --prefix server
npm ci --prefix execution-service
npm test
```

Tests that run code need Docker and the runner images from the quickstart. Without Docker they are
skipped, except in CI, where Docker is required.

The API, judge and pages have their own tests. CI runs them under both plain Docker and gVisor:

```bash
cd api && npm ci && DATABASE_URL=postgres://... npm test           # makes and removes its own database
cd web && npm ci && ORGANISER_EMAIL=you@example.com npm run e2e    # needs Chrome and the running quickstart
cd judge && go test ./... && make images && JUDGE_RUNTIME=runc go test -tags integration ./worker
```

## Architecture today

```mermaid
flowchart LR
  B[Browser<br/>React, Monaco, Yjs] -->|HTTP, Socket.IO, WebSocket| S[Server<br/>Node, Express]
  S --> R[(Redis<br/>documents, BullMQ)]
  R --> E[Execution service<br/>Node]
  E -->|Docker socket| C[One container per run]

  W[Browser<br/>React, CodeMirror] -->|HTTP| A
  A[API and pages<br/>Node, TypeScript] --> P[(PostgreSQL<br/>data and job queue)]
  J[Judge<br/>Go] -->|HTTP: claim, renew, report| A
  J --> D[One container per submission]
```

The two halves are not connected yet. See the target design in [docs/PLAN.md](docs/PLAN.md#4-target-design).

## Known limits

- One person can ask for 300 sign-in codes an hour, enough to use up a small mail account or to block email
  sign-in for others on the same network. GitHub sign-in still works. Before a real contest, limit sign-in to
  the college's email addresses.
- In a contest, one person can have 5 submissions waiting. A few people with very slow programs can still make
  others wait longer.
- A contest cannot use a problem that is in another unfinished contest. Problems of a finished contest are public.
- Rate limits are counted in memory, so only one API server can run.
- A program's reported time and memory can leak small hints about a hidden test.
- When a sample crashes, you see the verdict but not the error text.
- Statements have no formulas, and tests are typed in, not uploaded.
- The judge has not run on a separate machine yet.
- No accounts in the editor. Anyone with a room ID can read and edit that room.
- Rooms, chat and snapshots are kept in memory and are lost on restart, so only one server can run.
- The execution service controls the host's Docker, so it must not face untrusted networks.
- Program output is cut at 512 KB only after the program ends. Until then it uses host disk.
- Rate limits are per IP address, which does not suit a college lab behind one address.

## Roadmap

1. Deployment and a real contest
2. Interview rooms
3. Plagiarism detection and hints after a contest

## License

[MIT](LICENSE)
