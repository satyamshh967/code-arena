# CodeArena

A platform for colleges to run live coding contests and mock interviews. **Work in progress:** there
is no contest system yet and no live site.

It starts from [collab-code](https://github.com/satyamshh967/collab-code), a shared code editor, and
will take ideas from [smart-interview](https://github.com/satyamshh967/smart-interview). The plan is
in [docs/PLAN.md](docs/PLAN.md), and the reasons behind it are in [docs/DECISIONS.md](docs/DECISIONS.md).

## What works today

- Several people edit the same file at once, with live cursors (Yjs and Monaco).
- Rooms with chat, snapshots and a shared interview timer.
- Running JavaScript, Python and Java in a Docker container with no network, a non-root user, no
  capabilities, and limits on memory, CPU, processes and time. Without Docker, a run is refused.

- A new judge for Python, JavaScript, C++ and Java. It gives six verdicts, runs each submission in a
  locked-down container (optionally with gVisor), and survives a judge being killed in the middle of a
  job. It has an API but no screens yet, so the editor above does not use it.
  Speed: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Quickstart

You need Docker and Node.js 24.

```bash
git clone https://github.com/satyamshh967/code-arena.git
cd code-arena
docker compose -f docker/docker-compose.yml --profile runners build
docker compose -f docker/docker-compose.yml up --build
```

Open http://localhost:3000.

### The new judge

You need Linux (or WSL2 on Windows) with Docker, Go 1.26 and `make`. From the repository folder:

```bash
sh setup.sh                      # creates .env with random secrets
docker compose up -d --build --wait
docker compose exec -T db psql -qU postgres < load/seed.sql
sh judge/run.sh                  # keeps running; JUDGE_RUNTIME=runsc uses gVisor
```

In a second terminal, submit a program and read the verdict:

```bash
. ./.env
curl -s localhost:4000/api/submissions -H "Authorization: Bearer $API_TOKEN" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" -H 'Content-Type: application/json' \
  -d '{"problem":"sum","language":"python","source":"print(sum(map(int, input().split())))"}'
curl -s localhost:4000/api/submissions/1 -H "Authorization: Bearer $API_TOKEN"
```

## Tests

```bash
npm ci
npm ci --prefix server
npm ci --prefix execution-service
npm test
```

Tests that run code need Docker and the runner images from the quickstart. Without Docker they are
skipped, except in CI, where Docker is required.

The new API and judge have their own tests, run in CI under both plain Docker and gVisor:

```bash
cd judge && go test ./... && make images && JUDGE_RUNTIME=runc go test -tags integration ./worker
```

## Architecture today

```mermaid
flowchart LR
  B[Browser<br/>React, Monaco, Yjs] -->|HTTP, Socket.IO, WebSocket| S[Server<br/>Node, Express]
  S --> R[(Redis<br/>documents, BullMQ)]
  R --> E[Execution service<br/>Node]
  E -->|Docker socket| C[One container per run]

  A[New API<br/>Node, TypeScript] --> P[(PostgreSQL<br/>data and job queue)]
  J[Judge<br/>Go] -->|HTTP: claim, renew, report| A
  J --> D[One container per submission]
```

The two halves are not connected yet. See the target design in [docs/PLAN.md](docs/PLAN.md#4-target-design).

## Known limits

- The new API has one shared token for submitting. Accounts come next.
- The judge has not run on a separate machine yet.
- No accounts in the editor. Anyone with a room ID can read and edit that room.
- Rooms, chat and snapshots are kept in memory and are lost on restart, so only one server can run.
- The execution service controls the host's Docker, so it must not face untrusted networks.
- Program output is cut at 512 KB only after the program ends. Until then it uses host disk.
- Rate limits are per IP address, which does not suit a college lab behind one address.

## Roadmap

1. Accounts and problems
2. Contests with a live leaderboard
3. Deployment and a real contest
4. Interview rooms
5. Plagiarism detection and hints after a contest

## License

[MIT](LICENSE)
