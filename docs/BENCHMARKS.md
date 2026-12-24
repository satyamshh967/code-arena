# Benchmarks

Only measured numbers, with how to repeat them.

## Judge: everyone submits at once

24 December 2026, phase 1. 120 people submit at the same moment and wait for a verdict, a quarter each in
Python, C++, Java and JavaScript. Each program is correct, tiny, and runs 10 tests. gVisor was on.

| Judged at a time | Per minute | Median wait | p95 wait | Last verdict | API p95 |
|---|---|---|---|---|---|
| 4 | 138 | 24.6 s | 49.1 s | 52.1 s | 21 ms |
| 8 | 193 | 16.1 s | 34.2 s | 37.2 s | 28 ms |

One run each, so expect some variation: an earlier version reached 156 and 231. Every submission was
accepted, with one verdict each. The wait is checked once a second.

**Machine:** laptop, Intel Core i9-14900HX, Ubuntu 26.04 in WSL2 with 32 threads and 7.6 GB of memory.
Database, API, judge and k6 all ran on it, on the host network.

**What this does not show**

- A rented server will be slower: this is a fast laptop processor.
- Slow or heavy programs take longer. These use 20 to 163 ms of CPU time on average.
- The judge was not on a separate machine, so there was no network in between.

**Repeat it** (Linux or WSL2, with gVisor installed):

```bash
sh setup.sh you@example.com && docker compose up -d --build --wait
docker compose exec -T db psql -qU postgres < load/seed.sql
JUDGE_RUNTIME=runsc JUDGE_SLOTS=8 sh judge/run.sh     # in one terminal
export TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')   # in another
docker compose exec -T db psql -qU postgres -v token=$TOKEN < load/people.sql
PEOPLE=120 API_URL=http://localhost:4000 k6 run load/burst.js
```

## Pages: loading on a slow phone

24 December 2026, phase 2. Largest Contentful Paint (when the main content shows), three loads each, nothing cached.

| Page | Slowest | Median | Fastest | Layout shift |
|---|---|---|---|---|
| Problems | 1.86 s | 1.82 s | 1.52 s | 0 |
| Solve | 2.50 s | 2.33 s | 2.18 s | 0 |
| Sign in | 1.76 s | 1.74 s | 1.67 s | 0 |

**How:** Edge at 360 px, slowed through its developer tools to 1.6 Mbit/s, 150 ms delay and a 4 times slower
processor. The server ran on the same laptop. Real phones and INP are not measured yet.

## A whole contest with 300 people

24 December 2026, phase 3. A one-minute contest with one small problem. Everyone joins, reads it and sends one wrong
attempt. Every 5 to 7 seconds they load the contest and the leaderboard and save a draft. In the last seconds, all 300
send their solution. Every third submission is sent twice at the same moment.

| Accepted | Stored | Judged once | Duplicates | Wrong verdicts | Final verdict: median, p95, last |
|---|---|---|---|---|---|
| 600 | 600 | 600 | 0 | 0 | 25.6 s, 45.1 s, 46.6 s |
| 600 | 600 | 600 | 0 | 0 | 31.1 s, 55.3 s, 56.8 s |

The second run is the current code, after the security fixes. Its API answered 14,188 requests: median 3 ms,
p95 10 ms, slowest 1.1 s, no errors. On the same machine as above, with gVisor, 8 programs judged at a time, half Python and half C++. A real contest has larger tests and slower
programs, so its verdicts will take longer.

**Repeat it:** start the README quickstart with `JUDGE_SLOTS=8 JUDGE_RUNTIME=runsc`, add the people as above, then:

```bash
docker compose exec -T db psql -qtAU postgres -c "INSERT INTO contests (title, starts_at, ends_at) VALUES ('Load', now(), now() + interval '63 seconds') RETURNING id"
docker compose exec -T db psql -qU postgres -c "INSERT INTO contest_problems SELECT 1, 1, id FROM problems WHERE slug = 'sum'"   # 1 is the id above
CONTEST=1 PEOPLE=300 SECONDS=60 API_URL=http://localhost:4000 k6 run load/contest.js
docker compose exec -T db psql -xU postgres -v contest=1 < load/check.sql
```

## Leaderboard with 300 people

24 December 2026, phase 3. The longest pause when a new leaderboard arrives, every 5 seconds. Edge, 1280 px, with the
processor slowed down 4 times. In each update, 10 people climb 15 to 24 places.

| Version | Longest pause |
|---|---|
| First: all 300 rows, hidden words in each cell | 1.7 s |
| Now: the top 100 and you, plain cells, fixed columns | 0.08 s |

One run each, with two updates. "Show all" brings back the other rows and was not measured.
