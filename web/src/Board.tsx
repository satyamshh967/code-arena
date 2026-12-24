import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useData } from './api.ts';
import { Clock, letter, useContest } from './contestData.tsx';
import { LoadError, Skeleton, useMe, useTitle } from './ui.tsx';

type Cell = { minute: number | null; tries: number; pending: number };
type Row = { rank: number; id: string; name: string; solved: number; penalty: number; cells: Cell[] };
type Data = { frozen: boolean; judging: number; problems: { position: number; title: string }[]; rows: Row[] };

/** Rows glide to their new place. Only rows that are in view move, so 300 people stay smooth. */
function useGlide(rows: Row[] | undefined) {
  const body = useRef<HTMLTableSectionElement>(null);
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    if (!body.current) return;
    const next = new Map<string, number>();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const moves: [HTMLElement, number][] = [];
    const top = body.current.getBoundingClientRect().top;
    for (const row of body.current.children as Iterable<HTMLElement>) {
      const y = row.offsetTop;
      const before = last.current.get(row.dataset.id!);
      next.set(row.dataset.id!, y);
      const inView = (at: number) => top + at > -100 && top + at < innerHeight + 100;
      if (!calm && before !== undefined && before !== y && (inView(y) || inView(before))) moves.push([row, before - y]);
    }
    last.current = next;
    for (const [row, by] of moves) row.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }, [rows]);
  return body;
}

// Plain text without hidden words, because 300 rows make thousands of cells. The key under the table explains them.
function Result({ c }: { c: Cell }) {
  const wrong = c.tries ? <small>{c.tries}✕</small> : null;
  if (c.minute !== null) return <td className="good"><b>{c.minute}</b>{wrong}</td>;
  if (c.pending) return <td className="warn"><b>?</b><small>{c.pending} sent</small></td>;
  return <td className="bad">{wrong}</td>;
}

const TOP = 100;

export default function Board() {
  const id = useParams().id!;
  const me = useMe().user;
  const contest = useContest(id);
  const [everything, setEverything] = useState(false);
  const { data, error, reload } = useData<Data>(me ? `/contests/${encodeURIComponent(id)}/board${everything ? '?everything=1' : ''}` : null, 5);
  const [whole, setWhole] = useState(false);
  const rows = useMemo(() => (whole ? data?.rows : data?.rows.filter((r, i) => i < TOP || r.id === me?.id)), [data, whole, me]);
  const body = useGlide(rows);
  const c = contest.data;
  useTitle(c ? `Leaderboard, ${c.title}` : 'Leaderboard');
  if (!me) return <main className="page narrow"><h1>Leaderboard</h1><p>It shows people's names, so you need to sign in to see it.</p><p><Link className="button primary" to={`/signin?next=/contests/${id}/board`}>Sign in</Link></p></main>;
  if (contest.error && !c) return <LoadError error={contest.error} retry={contest.reload} />;
  if (error && !data) return <LoadError error={error} retry={reload} />;
  if (!data || !rows || !c) return <main className="page wide"><Skeleton lines={8} /></main>;
  return (
    <main className="page wide">
      <div className="row between"><h1>Leaderboard</h1><Clock contest={c} reload={contest.reload} /></div>
      <p className="row"><Link to={`/contests/${id}`}>{c.title}</Link>
        {c.canManage && c.frozen ? <label className="check"><input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} />Show results hidden by the freeze (only you see them)</label> : null}</p>
      <div role="status">
        {error ? <p className="notice">The connection was lost. This is the last known leaderboard.</p>
          : data.frozen ? <p className="notice">The leaderboard is frozen. New attempts show as “?” until the organisers reveal the final results.</p>
            : c.phase === 'over' && data.judging ? <p className="notice">{data.judging} {data.judging === 1 ? 'submission is' : 'submissions are'} still being judged.</p> : null}
      </div>
      {data.rows.length === 0 ? <p className="empty">Nobody has joined yet.</p> : (
        <div className="scroll" tabIndex={0} role="region" aria-label="Leaderboard table">
          <table className="board" style={{ minWidth: `${21 + data.problems.length * 3.5}rem` }}>
            <thead><tr><th scope="col">Rank</th><th scope="col">Name</th><th scope="col">Solved</th><th scope="col">Penalty</th>
              {data.problems.map((p) => <th scope="col" key={p.position} title={p.title}>{letter(p.position)}</th>)}</tr></thead>
            <tbody ref={body}>
              {rows.map((r) => (
                <tr key={r.id} data-id={r.id} className={r.id === me.id ? 'me' : undefined}>
                  <td>{r.rank}</td><th scope="row">{r.name}{r.id === me.id ? <span className="hidden"> (you)</span> : null}</th><td><b>{r.solved}</b></td><td>{r.penalty}</td>
                  {r.cells.map((cell, i) => <Result key={i} c={cell} />)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!whole && rows.length < data.rows.length ? <p className="row"><button onClick={() => setWhole(true)}>Show all {data.rows.length} people</button><span className="muted">This is the top {TOP}{rows.length > TOP ? ' and you' : ''}.</span></p> : null}
      <p className="muted">A green number is the minute a problem was solved, ✕ counts wrong attempts, and “?” is waiting for a result. More problems solved wins, then the lower penalty: the minute of each solved problem, plus 20 for every wrong attempt before it. Failing a sample or not compiling costs nothing.</p>
    </main>
  );
}
