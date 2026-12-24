import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, useData } from './api.ts';
import { Icon, LoadError, Problem, Skeleton, useMe, useTitle } from './ui.tsx';

type List = { problems: { slug: string; title: string; published: boolean; solved: boolean }[]; total: number; pageSize: number };

function NewProblem() {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const slug = title.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-|-$/g, '');
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!slug) return setError('Use at least one English letter or number, for the web address');
    try {
      await api('/problems', 'POST', { title, slug });
      navigate(`/problems/${slug}/edit`);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <form className="new" onSubmit={create}>
      <label htmlFor="title">New problem</label>
      <div className="row">
        <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" maxLength={120} required />
        <button className="primary">Create draft</button>
      </div>
      {error ? <Problem>{error}</Problem> : null}
    </form>
  );
}

export default function Problems() {
  useTitle('Problems');
  const { user } = useMe();
  const [params] = useSearchParams();
  const page = Number(params.get('page')) || 1;
  const { data, error, reload } = useData<List>(`/problems?page=${page}`);
  if (error && !data) return <LoadError error={error} retry={reload} />;
  const setter = user && user.role !== 'student';
  return (
    <main className="page">
      <h1>Problems</h1>
      {setter ? <NewProblem /> : null}
      {!data ? <Skeleton lines={8} /> : data.problems.length === 0 ? (
        <p className="empty">{setter ? 'No problems yet. Give the first one a title above.' : 'No problems yet. They appear here as soon as a setter publishes one.'}</p>
      ) : (
        <ul className="list">
          {data.problems.map((p) => (
            <li key={p.slug}>
              <Link to={`/problems/${p.slug}${p.published ? '' : '/edit'}`}>{p.title}</Link>
              {p.solved ? <span className="verdict good"><Icon kind="good" />Solved</span> : null}
              {p.published ? null : <span className="tag">Draft</span>}
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize ? (
        <nav className="row" aria-label="Pages">
          {page > 1 ? <Link to={`/?page=${page - 1}`}>Newer</Link> : null}
          <span>Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
          {page * data.pageSize < data.total ? <Link to={`/?page=${page + 1}`}>Older</Link> : null}
        </nav>
      ) : null}
    </main>
  );
}
