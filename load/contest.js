// A whole contest: people read, save drafts and watch the leaderboard, then everyone submits in the last seconds.
// Every third submission is sent twice, as a browser does when an answer is lost.
// PEOPLE=300 SECONDS=60 CONTEST=1 API_URL=http://localhost:4000 TOKEN=... k6 run load/contest.js
// load/check.sql then compares what was accepted with what was stored.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.6.0/index.js';

const people = Number(__ENV.PEOPLE || 300);
const seconds = Number(__ENV.SECONDS || 60); // until the contest ends
const api = `${__ENV.API_URL}/api`;
const contest = `${api}/contests/${__ENV.CONTEST}`;
const wait = new Trend('time_to_verdict', true);
const sent = new Counter('sent');
const late = new Counter('too_late');

const right = {
  python: 'a, b = map(int, input().split())\nprint(a + b)',
  cpp: '#include <iostream>\nint main() { int a, b; std::cin >> a >> b; std::cout << a + b; }',
};

export const options = {
  scenarios: { contest: { executor: 'per-vu-iterations', vus: people, iterations: 1, maxDuration: '10m' } },
  thresholds: { checks: ['rate==1'], 'http_req_failed{expected:yes}': ['rate==0'] },
  summaryTrendStats: ['med', 'p(95)', 'max'],
};

export default function () {
  const start = Date.now();
  const headers = { Cookie: `session=${__ENV.TOKEN}-${__VU}`, 'Content-Type': 'application/json' }; // from load/people.sql
  const get = (url, name) => http.get(url, { headers, tags: { name, expected: 'yes' } });
  const language = __VU % 2 ? 'python' : 'cpp';

  function submit(source, name) {
    const params = { headers: Object.assign({ 'Idempotency-Key': uuidv4() }, headers), tags: { name } };
    const body = JSON.stringify({ problem: 'sum', language, source, contest: __ENV.CONTEST });
    const answers = __VU % 3 ? [http.post(`${api}/submissions`, body, params)]
      : http.batch([['POST', `${api}/submissions`, body, params], ['POST', `${api}/submissions`, body, params]]);
    if (answers[0].status === 409) { late.add(1); return null; }
    if (!check(answers, { accepted: (a) => a.every((r) => r.status === 202 && r.json('id') === answers[0].json('id')) })) return null;
    sent.add(1);
    return answers[0].json('id');
  }

  check(http.post(`${contest}/register`, '{}', { headers, tags: { name: 'join', expected: 'yes' } }), { joined: (r) => r.status === 204 });
  sleep(Math.random() * 5);
  check(get(`${contest}/problems/1`, 'problem'), { 'problem shown': (r) => r.status === 200 });

  // One wrong attempt, spread over the first half
  sleep(Math.random() * seconds * 0.4);
  submit(language === 'python' ? 'print(input())' : 'int main() { }', 'submit');

  // Then what an open page does, until the last moments
  const last = seconds * 1000 - 1500 - Math.random() * 3000;
  while (Date.now() - start < last) {
    get(contest, 'contest');
    get(`${contest}/board`, 'board');
    http.put(`${contest}/drafts`, JSON.stringify({ problem: 'sum', language, source: `${right[language]}\n${Date.now()}` }), { headers, tags: { name: 'draft', expected: 'yes' } });
    sleep(Math.max(0, Math.min(5 + Math.random() * 2, (last - (Date.now() - start)) / 1000)));
  }

  const clicked = Date.now();
  const id = submit(right[language], 'final submit');
  if (!id) return;
  for (;;) {
    sleep(1.5);
    const s = get(`${api}/submissions/${id}`, 'verdict').json();
    if (s.status !== 'done') continue;
    wait.add(Date.now() - clicked);
    check(s, { 'right verdict': (x) => x.verdict === 'accepted' });
    return;
  }
}

export function handleSummary({ metrics: m }) {
  const s = (ms) => `${(ms / 1000).toFixed(1)} s`;
  const v = m.time_to_verdict.values;
  return {
    stdout: `${people} people: ${m.sent.values.count} submissions accepted, ${m.too_late ? m.too_late.values.count : 0} too late. ` +
      `Final verdict after ${s(v.med)} (median), ${s(v['p(95)'])} (p95), ${s(v.max)} (last). ` +
      `${m.http_reqs.values.count} requests, median ${m.http_req_duration.values.med.toFixed(0)} ms, p95 ${m.http_req_duration.values['p(95)'].toFixed(0)} ms, ` +
      `slowest ${m.http_req_duration.values.max.toFixed(0)} ms. Checks: ${m.checks.values.passes} passed, ${m.checks.values.fails} failed.\n`,
  };
}
