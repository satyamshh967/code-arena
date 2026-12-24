// Everyone submits at the same moment, as at the end of a contest, and waits for a verdict.
// PEOPLE=120 API_URL=http://localhost:4000 TOKEN=... k6 run load/burst.js
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.6.0/index.js';

const people = Number(__ENV.PEOPLE || 120);
const url = `${__ENV.API_URL}/api/submissions`;
const wait = new Trend('time_to_verdict', true);

const programs = [
  ['python', 'a, b = map(int, input().split())\nprint(a + b)'],
  ['cpp', '#include <iostream>\nint main() { int a, b; std::cin >> a >> b; std::cout << a + b; }'],
  ['java', 'public class Main { public static void main(String[] x) { var s = new java.util.Scanner(System.in); System.out.println(s.nextInt() + s.nextInt()); } }'],
  ['javascript', "const [a, b] = require('fs').readFileSync(0, 'utf8').split(' ').map(Number); console.log(a + b)"],
];

export const options = {
  scenarios: { burst: { executor: 'per-vu-iterations', vus: people, iterations: 1, maxDuration: '5m' } },
  thresholds: { checks: ['rate==1'], http_req_failed: ['rate==0'] },
  summaryTrendStats: ['med', 'p(95)', 'max'],
};

export default function () {
  const start = Date.now();
  const headers = { Cookie: `session=${__ENV.TOKEN}-${__VU}`, 'Content-Type': 'application/json' }; // from load/people.sql
  const [language, source] = programs[__VU % programs.length];
  const res = http.post(url, JSON.stringify({ problem: 'sum', language, source }), { headers: { ...headers, 'Idempotency-Key': uuidv4() } });
  if (!check(res, { queued: (r) => r.status === 202 })) fail(res.body);
  for (;;) {
    sleep(1);
    const s = http.get(`${url}/${res.json('id')}`, { headers, tags: { name: 'status' } }).json();
    if (s.status !== 'done') continue;
    wait.add(Date.now() - start);
    check(s, { accepted: (x) => x.verdict === 'accepted' });
    return;
  }
}

export function handleSummary(data) {
  const v = data.metrics.time_to_verdict.values;
  const s = (ms) => `${(ms / 1000).toFixed(1)} s`;
  const checks = data.metrics.checks.values;
  return {
    stdout: `${people} submissions at once: ${Math.round(people / (v.max / 60000))} per minute, ` +
      `verdict after ${s(v.med)} (median), ${s(v['p(95)'])} (p95), ${s(v.max)} (last). ` +
      `API p95 ${data.metrics.http_req_duration.values['p(95)'].toFixed(0)} ms. Checks: ${checks.passes} passed, ${checks.fails} failed.\n`,
  };
}
