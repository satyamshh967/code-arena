import { type KeyboardEvent, lazy, type PointerEvent, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Statement } from './Statement.tsx';
import { Link, useParams } from 'react-router';
import { api, ApiError, type Language, type Problem as ProblemData, type Sample, store, type Submission, type SubmissionDetail, useData } from './api.ts';
import { useVerdict, waiting } from './judging.ts';
import { LANGUAGES, LoadError, Problem, Skeleton, useMe, useTitle, VerdictLabel } from './ui.tsx';

// The editor is large, so the problem text does not wait for it
const Editor = lazy(() => import('./Editor.tsx'));

const STARTERS: Record<Language, string> = {
  python: '',
  cpp: '#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    \n}\n',
  java: 'import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner in = new Scanner(System.in);\n    }\n}\n',
  javascript: "const lines = require('fs').readFileSync(0, 'utf8').split('\\n');\n",
};
const isLanguage = (s: string | null): s is Language => s !== null && s in LANGUAGES;

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="quiet small" aria-label={`Copy ${label}`}
      onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

const Samples = ({ samples }: { samples: Sample[] }) => samples.map((s, i) => (
  <section className="sample" key={i} aria-label={`Sample ${i + 1}`}>
    {([['Input', s.input], ['Output', s.expected]] as const).map(([name, text]) => (
      <div key={name}>
        <h2>{name} {i + 1}<Copy text={text} label={`${name.toLowerCase()} ${i + 1}`} /></h2>
        <pre tabIndex={0}>{text}</pre>
      </div>
    ))}
  </section>
));

function Result({ result, samples }: { result: SubmissionDetail; samples: Sample[] }) {
  const { verdict, failedTest, cpuMs, memoryKb, message } = result;
  const sample = verdict !== 'accepted' && failedTest ? samples[failedTest - 1] : undefined;
  return (
    <>
      <p className="row">
        <VerdictLabel verdict={verdict!} />
        {failedTest ? <span>{sample ? `on sample ${failedTest}` : `on test ${failedTest}, which is hidden`}</span> : null}
        {cpuMs !== null && verdict !== 'compile_error' ? <span className="muted">{cpuMs} ms, {((memoryKb ?? 0) / 1024).toFixed(0)} MB</span> : null}
      </p>
      {verdict === 'judge_error' ? <p>This is not your fault. Submit it again.</p> : null}
      {sample && verdict === 'wrong_answer' ? (
        <div className="compare">
          <div><h2>Your output</h2><pre tabIndex={0}>{message || '(nothing)'}</pre></div>
          <div><h2>Expected</h2><pre tabIndex={0}>{sample.expected}</pre></div>
        </div>
      ) : message ? <pre tabIndex={0}>{message}</pre> : null}
    </>
  );
}

function History({ data, slug }: { data: Submission[] | undefined; slug: string }) {
  const [older, setOlder] = useState<Submission[]>([]);
  const [error, setError] = useState('');
  if (!data) return <Skeleton lines={3} />;
  if (!data.length) return <p className="empty">Nothing yet. Your submissions to this problem appear here.</p>;
  const all = [...data, ...older.filter((o) => !data.some((d) => d.id === o.id))];
  const more = async () => {
    try {
      const next = (await api<{ submissions: Submission[] }>(`/submissions?problem=${slug}&before=${all.at(-1)!.id}`)).submissions;
      setOlder([...older, ...next]);
      setError(next.length ? '' : 'That was the first one.');
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <>
      <ul className="list">
        {all.map((s) => (
          <li key={s.id}>
            {s.verdict ? <VerdictLabel verdict={s.verdict} /> : <span>Judging…</span>}
            <span className="muted">{s.failedTest ? `Test ${s.failedTest}, ` : ''}{LANGUAGES[s.language]}, <time dateTime={s.createdAt}>{new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></span>
          </li>
        ))}
      </ul>
      {error ? <p role="status">{error}</p> : all.length >= 20 ? <button onClick={() => void more()}>Show older</button> : null}
    </>
  );
}

/** Set when the problem is solved in a contest. `save` keeps a draft on the server, so it survives a broken computer. */
export type InContest = { id: string; open: boolean; drafts: Partial<Record<Language, string>>; save: (language: Language, source: string) => Promise<void>; judged: () => void };

export function Workspace({ problem, contest }: { problem: ProblemData; contest?: InContest }) {
  const { user } = useMe();
  const { slug, samples } = problem;
  const [tab, setTab] = useState<'problem' | 'history' | 'code'>('problem');
  const [split, setSplit] = useState(() => Number(store.get('split')) || 45);
  const saved = store.get('language');
  const [language, setLanguage] = useState<Language>(isLanguage(saved) ? saved : 'python');
  // In a contest the draft carries the person's id, because students share lab computers
  const draft = contest ? `draft:${contest.id}:${user?.id}:${slug}:${language}` : `draft:${slug}:${language}`;
  const mayLeave = contest ? contest.open : problem.published;
  const code = useRef('');
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const history = useData<{ submissions: Submission[] }>(user ? `/submissions?problem=${slug}${contest ? `&contest=${contest.id}` : ''}` : null);
  const newest = history.data?.submissions[0];
  // After a reload, keep following a submission that was still being judged
  const following = id ?? (newest && newest.status !== 'done' ? newest.id : null);
  const result = useVerdict(following);
  const done = result?.status === 'done';
  const [refreshed, setRefreshed] = useState<string | null>(null);
  if (done && refreshed !== result.id) {
    setRefreshed(result.id);
    setId(result.id);
    history.reload();
    contest?.judged();
  }

  // One key for one piece of code: trying again after a lost connection cannot submit it twice
  const attempt = useRef({ code: '', key: '' });
  async function submit() {
    if (sending || !user) return;
    const source = code.current;
    const wanted = `${language}\n${source}`;
    if (attempt.current.code !== wanted) attempt.current = { code: wanted, key: crypto.randomUUID() };
    setSending(true);
    setError('');
    try {
      setId((await api<{ id: string }>('/submissions', 'POST', { problem: slug, language, source, contest: contest?.id }, { 'Idempotency-Key': attempt.current.key })).id);
      attempt.current = { code: '', key: '' };
      setTab('code');
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'You were signed out. Sign in again: your code is saved in this browser.' : (err as Error).message);
    } finally { setSending(false); }
  }

  const box = useRef<HTMLElement>(null);
  const resize = (percent: number) => {
    const next = Math.round(Math.min(70, Math.max(25, percent)));
    setSplit(next);
    store.set('split', String(next));
  };
  const drag = (e: PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { left, width } = box.current!.getBoundingClientRect();
    resize(((e.clientX - left) / width) * 100);
  };
  const nudge = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
    if (step) { e.preventDefault(); resize(split + step); }
  };

  // Code on this computer wins only if it never reached the server
  const initial = (contest && !store.get(`${draft}:unsent`) ? contest.drafts[language] : null) ?? store.get(draft) ?? STARTERS[language];
  const tabs = [['problem', 'Problem'], ['history', 'Submissions'], ['code', 'Code']] as const;
  return (
    <main className="solve" ref={box} data-tab={tab} style={{ '--split': `${split}%` } as React.CSSProperties}>
      <div className="tabs">
        {tabs.map(([key, label]) => <button key={key} className={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      <div className="pane statement" tabIndex={-1}>
        <h1>{problem.title}</h1>
        <p className="muted row">
          <span>{problem.timeLimitMs / 1000} s</span><span>{problem.memoryLimitMb} MB</span>
          {problem.canEdit ? <Link to={`/problems/${slug}/edit`}>Edit</Link> : null}
          {problem.published || contest ? null : <span className="tag">Draft</span>}
        </p>
        {tab === 'history' ? (
          <section aria-label="Your submissions">
            {!user ? <p className="empty">Sign in to see your submissions.</p>
              : history.error && !history.data ? <Problem>{history.error.message}</Problem> : <History data={history.data?.submissions} slug={slug} />}
          </section>
        ) : (
          <><div className="prose"><Statement>{problem.statement}</Statement></div><Samples samples={samples} /></>
        )}
      </div>
      <div className="split" role="separator" aria-orientation="vertical" aria-label="Width of the problem" aria-valuenow={split} aria-valuemin={25} aria-valuemax={70}
        tabIndex={0} onKeyDown={nudge} onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={drag} />
      <div className="pane work">
        <div className="bar">
          <label className="hidden" htmlFor="language">Language</label>
          <select id="language" value={language} onChange={(e) => { setLanguage(e.target.value as Language); store.set('language', e.target.value); }}>
            {Object.entries(LANGUAGES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
          {!mayLeave ? <span className="muted">{contest ? 'You cannot submit now' : 'Publish the problem to submit'}</span>
            : user ? <button className="primary" disabled={sending} onClick={() => void submit()} title="Ctrl+Enter">{sending ? 'Sending…' : 'Submit'}<kbd>Ctrl Enter</kbd></button>
              : <Link className="button primary" to={`/signin?next=/problems/${slug}`}>Sign in to submit</Link>}
        </div>
        <CodeBox key={draft} draft={draft} language={language} initial={initial} code={code} submit={() => void submit()} save={contest?.open ? contest.save : undefined} />
        <div className="result" role="status">
          {error ? <Problem>{error}</Problem> : null}
          {following ? done ? <><Result result={result} samples={samples} />{contest && isFree(result, samples) ? <p className="muted">No penalty for this one.</p> : null}</> : <p className="judging">{waiting(result)}</p>
            : error ? null : <p className="muted">Your verdict appears here.</p>}
        </div>
      </div>
    </main>
  );
}

/** Separate, so that typing does not draw the whole page again. */
function CodeBox({ draft, language, initial, code, submit, save }: {
  draft: string; language: Language; initial: string; code: React.RefObject<string>; submit: () => void; save: InContest['save'] | undefined;
}) {
  useState(() => { code.current = initial; });
  const sync = useSync(draft, language, save);
  return (
    <Suspense fallback={<div className="editor"><Skeleton lines={3} /></div>}>
      <Editor label="Your code" language={language} initial={initial} onSubmit={submit}
        onChange={(text) => { code.current = text; store.set(draft, text); sync(text); }} />
    </Suspense>
  );
}

/** Sends the code to the server a few seconds after typing, and keeps trying while there is no connection. */
function useSync(draft: string, language: Language, save: InContest['save'] | undefined) {
  const latest = useRef({ text: '', sent: true, save });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { latest.current.save = save; });
  const send = useCallback(async () => {
    const { text, save } = latest.current;
    if (latest.current.sent || !save) return;
    try {
      await save(language, text);
      if (latest.current.text === text) { latest.current.sent = true; store.set(`${draft}:unsent`, ''); }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) return; // the contest is over
    }
    if (!latest.current.sent) { clearTimeout(timer.current); timer.current = setTimeout(() => void send(), 3000); }
  }, [draft, language]);
  useEffect(() => () => { clearTimeout(timer.current); void send(); }, [send]);
  return (text: string) => {
    if (!latest.current.save) return;
    const waiting = !latest.current.sent;
    latest.current.text = text;
    latest.current.sent = false;
    store.set(`${draft}:unsent`, '1');
    if (!waiting) timer.current = setTimeout(() => void send(), 3000);
  };
}

const isFree = (r: SubmissionDetail, samples: Sample[]) =>
  r.verdict === 'compile_error' || r.verdict === 'judge_error' || (r.verdict !== 'accepted' && r.failedTest !== null && r.failedTest <= samples.length);

export default function Solve() {
  const slug = useParams().slug!;
  const { data, error, reload } = useData<ProblemData>(`/problems/${encodeURIComponent(slug)}`);
  useTitle(data?.title);
  if (data) return <Workspace key={slug} problem={data} />;
  return error ? <LoadError error={error} retry={reload} /> : <main className="page"><Skeleton lines={8} /></main>;
}
