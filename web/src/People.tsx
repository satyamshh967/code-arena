import { useDeferredValue, useState } from 'react';
import { api, type Role, type User, useData } from './api.ts';
import { LoadError, Problem, Skeleton, useMe, useTitle } from './ui.tsx';

export default function People() {
  useTitle('People');
  const me = useMe().user;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const { data, error, reload } = useData<{ users: User[]; total: number; pageSize: number }>(
    `/users?page=${page}&search=${encodeURIComponent(useDeferredValue(search))}`);
  if (error && !data) return <LoadError error={error} retry={reload} />;
  async function change(user: User, role: Role) {
    try {
      await api(`/users/${user.id}`, 'PATCH', { role });
      setMessage({ ok: `${user.name ?? user.email} is now ${role === 'organiser' ? 'an' : 'a'} ${role}.` });
    } catch (err) { setMessage({ error: (err as Error).message }); }
    reload();
  }
  return (
    <main className="page">
      <h1>People</h1>
      <p>Students solve problems. Setters also write them. Organisers can do everything, including this page.</p>
      <div>
        <label htmlFor="search">Find by name or email</label>
        <input id="search" type="search" value={search} maxLength={100} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      </div>
      <div role="status">{message.ok ? <p>{message.ok}</p> : null}</div>
      {message.error ? <Problem>{message.error}</Problem> : null}
      {!data ? <Skeleton /> : data.users.length === 0 ? <p className="empty">Nobody matches. People appear here after they sign in once.</p> : (
        <ul className="list people">
          {data.users.map((u) => (
            <li key={u.id}>
              <span><strong>{u.name ?? 'No name yet'}</strong><br />{u.email}</span>
              {u.id === me?.id ? <span className="tag">You, {u.role}</span> : (
                <select aria-label={`Role of ${u.name ?? u.email}`} value={u.role} onChange={(e) => void change(u, e.target.value as Role)}>
                  <option value="student">Student</option><option value="setter">Setter</option><option value="organiser">Organiser</option>
                </select>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize ? (
        <p className="row">
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
          <button disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</button>
        </p>
      ) : null}
    </main>
  );
}
