import { type FormEvent, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, useAttempt } from './api.ts';
import { Clock, type Contest as Data, type ContestProblem, letter, type Question, useContest, useNews, when } from './contestData.tsx';
import { Statement } from './Statement.tsx';
import { Icon, LoadError, Problem, Skeleton, useMe, useTitle } from './ui.tsx';

export function ProblemState({ p }: { p: ContestProblem }) {
  if (p.minute !== null) return <span className="verdict good"><Icon kind="good" />Solved</span>;
  if (p.pending) return <span className="muted">Judging…</span>;
  return p.tries ? <span className="muted">{p.tries} wrong</span> : null;
}

function Join({ contest, reload }: { contest: Data; reload: () => void }) {
  const { user } = useMe();
  const [error, setError] = useState('');
  const here = `/contests/${contest.id}`;
  if (contest.registered) return contest.phase === 'before' ? <p>You are in. The problems appear here when the contest starts.</p> : null;
  if (contest.phase === 'over' || contest.canManage) return null;
  if (!user) return <p><Link className="button primary" to={`/signin?next=${here}`}>Sign in to join</Link></p>;
  if (!user.name) return <p><Link className="button primary" to={`/signin?next=${here}`}>Add your name to join</Link></p>;
  return (
    <div>
      <button className="primary" onClick={() => void api(`${here}/register`, 'POST', {}).then(reload, (e) => setError(e.message))}>Join the contest</button>
      {error ? <Problem>{error}</Problem> : null}
    </div>
  );
}

function Answer({ contest, q, reload }: { contest: Data; q: Question; reload: () => void }) {
  const [answer, setAnswer] = useState(q.answer ?? '');
  const [open, setOpen] = useState(!q.answer);
  const [shared, setShared] = useState(q.public);
  const [error, setError] = useState('');
  if (!open) return <button className="quiet small" onClick={() => setOpen(true)}>Change the answer</button>;
  async function send(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/contests/${contest.id}/questions/${q.id}`, 'PATCH', { answer, public: shared });
      setOpen(false);
      reload();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <form className="ask" onSubmit={(e) => void send(e)}>
      <label htmlFor={`answer${q.id}`}>Answer</label>
      <textarea id={`answer${q.id}`} rows={2} maxLength={2000} required value={answer} onChange={(e) => setAnswer(e.target.value)} />
      <div className="row"><label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />Show everyone</label><button>Send answer</button></div>
      {error ? <Problem>{error}</Problem> : null}
    </form>
  );
}

function Questions({ contest, reload }: { contest: Data; reload: () => void }) {
  const [text, setText] = useState('');
  const [position, setPosition] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const { canManage, questions } = contest;
  const attempt = useAttempt();
  async function send(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api(`/contests/${contest.id}/questions`, 'POST', { text, position: position ? Number(position) : null }, attempt.headers(`${position} ${text}`));
      attempt.done();
      setText('');
      setSent(true);
      reload();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <section aria-label="Questions" className="stack">
      <h2>Questions and announcements</h2>
      {questions.length ? (
        <ul className="list questions">
          {questions.map((q) => (
            <li key={q.id}>
              <p className="muted">{q.question ? `${q.name ? `${q.name} asked` : q.mine ? 'You asked' : 'Question'}${q.position ? ` about problem ${letter(q.position)}` : ''}` : 'Announcement'}, <time dateTime={q.createdAt}>{when(q.createdAt)}</time></p>
              {q.question ? <p>{q.question}</p> : null}
              {q.answer ? <p><strong>{q.answer}</strong></p> : canManage ? null : <p className="muted">No answer yet</p>}
              {canManage && q.question ? <Answer contest={contest} q={q} reload={reload} /> : null}
            </li>
          ))}
        </ul>
      ) : <p className="muted">Nothing yet.</p>}
      {canManage || (contest.registered && contest.phase !== 'over') ? (
        <form className="ask" onSubmit={(e) => void send(e)}>
          <label htmlFor="question">{canManage ? 'Announce something to everyone' : 'Ask the organisers'}</label>
          <textarea id="question" rows={2} maxLength={1000} required value={text} onChange={(e) => { setText(e.target.value); setSent(false); }} />
          <div className="row">
            {contest.problems?.length ? (
              <><label className="hidden" htmlFor="about">About</label>
                <select id="about" value={position} onChange={(e) => setPosition(e.target.value)}>
                  <option value="">The whole contest</option>
                  {contest.problems.map((p) => <option key={p.position} value={p.position}>Problem {letter(p.position)}</option>)}
                </select></>
            ) : null}
            <button>{canManage ? 'Announce' : 'Ask'}</button><span role="status">{sent ? 'Sent.' : ''}</span>
          </div>
          {error ? <Problem>{error}</Problem> : null}
        </form>
      ) : null}
    </section>
  );
}

function Manage({ contest, reload }: { contest: Data; reload: () => void }) {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const base = `/contests/${contest.id}`;
  async function run(work: () => Promise<string>) {
    setError('');
    setMessage('');
    try { setMessage(await work()); reload(); } catch (err) { setError((err as Error).message); }
  }
  const broken = contest.problems?.filter((p) => !p.checked) ?? [];
  return (
    <section className="notice stack" aria-label="Organiser tools">
      <div className="row">
        <Link className="button" to={`${base}/edit`}>Edit contest</Link>
        <a className="button" href={`/api${base}/results.csv`} download>Download results</a>
        {contest.phase === 'over' && contest.frozen ? <button className="primary" onClick={() => void run(async () => { await api(`${base}/reveal`, 'POST', {}); return 'Everyone can see the final leaderboard now.'; })}>Reveal the final leaderboard</button> : null}
      </div>
      {contest.phase !== 'before' && contest.problems?.length ? (
        <div className="row">
          <span>Judge again after you change tests:</span>
          {contest.problems.map((p) => (
            <button key={p.position} className="small" aria-label={`Judge problem ${letter(p.position)} again`}
              onClick={() => void run(async () => `Judging ${(await api<{ count: number }>(`${base}/problems/${p.position}/rejudge`, 'POST', {})).count} submissions to problem ${letter(p.position)} again.`)}>{letter(p.position)}</button>
          ))}
        </div>
      ) : null}
      {broken.map((p) => <Problem key={p.slug}>Problem {letter(p.position)} was changed, and its reference solution has not passed since. <Link to={`/problems/${p.slug}/edit`}>Check it</Link></Problem>)}
      {contest.failed ? <Problem>The judge failed on {contest.failed} {contest.failed === 1 ? 'submission' : 'submissions'}, so an older verdict or none counts. Judge that problem again.</Problem> : null}
      <div role="status">{message}</div>
      {error ? <Problem>{error}</Problem> : null}
    </section>
  );
}

export default function Contest() {
  const { data, error, reload } = useContest(useParams().id!);
  useTitle(data?.title);
  const { news, markSeen } = useNews(data);
  useEffect(() => { if (news) markSeen(); }); // all of it is on this page
  if (!data) return error ? <LoadError error={error} retry={reload} /> : <main className="page"><Skeleton lines={8} /></main>;
  return (
    <main className="page">
      <div className="row between"><h1>{data.title}</h1><Clock contest={data} reload={reload} /></div>
      <p className="muted row"><span>{when(data.startsAt)} to {when(data.endsAt)}</span><span>{data.people} {data.people === 1 ? 'person' : 'people'} joined</span></p>
      <Join contest={data} reload={reload} />
      {data.canManage ? <Manage contest={data} reload={reload} /> : null}
      {data.description ? <div className="prose"><Statement>{data.description}</Statement></div> : null}
      {data.problems ? (
        <section className="stack" aria-label="Problems">
          <div className="row between"><h2>Problems</h2>{data.phase !== 'before' ? <Link to={`/contests/${data.id}/board`}>Leaderboard</Link> : null}</div>
          {data.problems.length ? (
            <ul className="list">
              {data.problems.map((p) => (
                <li key={p.position}><Link to={`/contests/${data.id}/problems/${letter(p.position)}`}>{letter(p.position)}. {p.title}</Link><ProblemState p={p} /></li>
              ))}
            </ul>
          ) : <p className="empty">This contest has no problems yet.</p>}
        </section>
      ) : data.phase === 'running' ? <p>Join to see the problems. <Link to={`/contests/${data.id}/board`}>Leaderboard</Link></p> : null}
      <Questions contest={data} reload={reload} />
    </main>
  );
}
