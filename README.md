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

## Quickstart

You need Docker and Node.js 24.

```bash
git clone https://github.com/satyamshh967/code-arena.git
cd code-arena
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

## Architecture today

```mermaid
flowchart LR
  B[Browser<br/>React, Monaco, Yjs] -->|HTTP, Socket.IO, WebSocket| S[Server<br/>Node, Express]
  S --> R[(Redis<br/>documents, BullMQ)]
  R --> E[Execution service<br/>Node]
  E -->|Docker socket| C[One container per run]
```

This will change: see the target design in [docs/PLAN.md](docs/PLAN.md#4-target-design).

## Known limits

- No accounts. Anyone with a room ID can read and edit that room.
- Rooms, chat and snapshots are kept in memory and are lost on restart, so only one server can run.
- The execution service controls the host's Docker, so it must not face untrusted networks.
- Program output is cut at 512 KB only after the program ends. Until then it uses host disk.
- Rate limits are per IP address, which does not suit a college lab behind one address.

## Roadmap

1. A new judge in Go, with an escape test suite and measured throughput
2. Accounts and problems
3. Contests with a live leaderboard
4. Deployment and a real contest
5. Interview rooms
6. Plagiarism detection and hints after a contest

## License

[MIT](LICENSE)
