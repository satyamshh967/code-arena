import { Link, useSearchParams } from 'react-router';
import { useData } from './api.ts';
import { when } from './contestData.tsx';
import { LoadError, Skeleton, useMe, useTitle } from './ui.tsx';

type Item = { id: string; title: string; startsAt: string; endsAt: string; now: string; registered: boolean };

export default function Contests() {
  useTitle('Contests');
  const organiser = useMe().user?.role === 'organiser';
  const [params] = useSearchParams();
  const page = Number(params.get('page')) || 1;
  const { data, error, reload } = useData<{ contests: Item[]; total: number; pageSize: number }>(`/contests?page=${page}`);
  if (error && !data) return <LoadError error={error} retry={reload} />;
  const state = (c: Item) => (c.now < c.startsAt ? 'Upcoming' : c.now < c.endsAt ? 'Running now' : 'Over');
  return (
    <main className="page">
      <div className="row between"><h1>Contests</h1>{organiser ? <Link className="button primary" to="/contests/new">New contest</Link> : null}</div>
      {!data ? <Skeleton /> : data.contests.length === 0 ? <p className="empty">No contests yet. They appear here as soon as an organiser plans one.</p> : (
        <ul className="list">
          {data.contests.map((c) => (
            <li key={c.id}>
              <Link to={`/contests/${c.id}`}>{c.title}</Link>
              <span className="row"><span className="muted"><time dateTime={c.startsAt}>{when(c.startsAt)}</time></span>
                {c.registered ? <span className="tag">Joined</span> : null}
                <span className={state(c) === 'Running now' ? 'tag live' : 'tag'}>{state(c)}</span></span>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize ? (
        <nav className="row" aria-label="Pages">
          {page > 1 ? <Link to={`/contests?page=${page - 1}`}>Newer</Link> : null}
          <span>Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
          {page * data.pageSize < data.total ? <Link to={`/contests?page=${page + 1}`}>Older</Link> : null}
        </nav>
      ) : null}
    </main>
  );
}
