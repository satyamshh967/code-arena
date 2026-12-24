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
