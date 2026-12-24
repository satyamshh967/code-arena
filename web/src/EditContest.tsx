import { type FormEvent, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, useAttempt, useData } from './api.ts';
import { type Contest, letter } from './contestData.tsx';
import { LoadError, Problem, Skeleton, useTitle } from './ui.tsx';

/** What a date field needs: local time without a zone. */
const local = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const tomorrow = (hour: number) => { const d = new Date(Date.now() + 86_400_000); d.setHours(hour, 0, 0, 0); return d.toISOString(); };

function Form({ contest }: { contest: Contest | null }) {
  const navigate = useNavigate();
  const known = useData<{ problems: { slug: string; title: string; published: boolean }[] }>('/problems').data?.problems ?? [];
  const [title, setTitle] = useState(contest?.title ?? '');
  const [description, setDescription] = useState(contest?.description ?? '');
  const [starts, setStarts] = useState(local(contest?.startsAt ?? tomorrow(10)));
  const [ends, setEnds] = useState(local(contest?.endsAt ?? tomorrow(12)));
  const [freeze, setFreeze] = useState(String(contest?.freezeMinutes ?? 30));
  const [problems, setProblems] = useState(contest?.problems?.map((p) => p.slug) ?? []);
  const [adding, setAdding] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useAttempt();
  const started = contest !== null && contest.phase !== 'before';
  const add = () => {
    const slug = adding.trim();
    if (slug && !problems.includes(slug)) setProblems([...problems, slug]);
    setAdding('');
  };
  const up = (i: number) => setProblems(problems.map((p, n) => (n === i - 1 ? problems[i]! : n === i ? problems[i - 1]! : p)));
  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const same = (field: string, old: string | undefined) => (old && field === local(old) ? old : new Date(field).toISOString()); // keeps the seconds
      const body = { title, description, startsAt: same(starts, contest?.startsAt), endsAt: same(ends, contest?.endsAt), freezeMinutes: Number(freeze) || 0, problems };
      const id = contest ? (await api(`/contests/${contest.id}`, 'PUT', body), contest.id) : (await api<{ id: string }>('/contests', 'POST', body, attempt.headers(JSON.stringify(body)))).id;
      navigate(`/contests/${id}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  async function remove() {
    try { await api(`/contests/${contest!.id}`, 'DELETE'); navigate('/contests'); } catch (err) { setError((err as Error).message); }
  }
  return (
    <main className="page">
      <h1>{contest ? 'Edit contest' : 'New contest'}</h1>
      <form className="stack" onSubmit={(e) => void save(e)}>
        <div className="fields"><div className="grow"><label htmlFor="title">Title</label><input id="title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></div></div>
        <div className="fields">
          <div className="date"><label htmlFor="starts">Starts</label><input id="starts" type="datetime-local" required disabled={started} value={starts} onChange={(e) => setStarts(e.target.value)} /></div>
          <div className="date"><label htmlFor="ends">Ends</label><input id="ends" type="datetime-local" required value={ends} onChange={(e) => setEnds(e.target.value)} /></div>
          <div className="date"><label htmlFor="freeze">Freeze, minutes before the end</label><input id="freeze" type="number" min={0} max={10000} value={freeze} onChange={(e) => setFreeze(e.target.value)} /></div>
        </div>
        <p className="muted">Times are in your own time zone. During the freeze, the leaderboard hides new results until you reveal them. 0 means no freeze.</p>
        <div><label htmlFor="description">Description and rules, written in Markdown</label><textarea id="description" rows={5} maxLength={20000} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
        <h2>Problems</h2>
        <p>Students see them when the contest starts. Keep them unpublished until then: use “Check only” in the problem editor.</p>
        {problems.length ? (
          <ol className="list" aria-label="Problems">
            {problems.map((slug, i) => (
              <li key={slug}><span>{letter(i + 1)}. {known.find((k) => k.slug === slug)?.title ?? contest?.problems?.find((p) => p.slug === slug)?.title ?? slug}</span>
                <span className="row">{known.find((k) => k.slug === slug)?.published ? <span className="tag">Already public</span> : null}{i ? <button type="button" className="quiet small" aria-label={`Move ${slug} up`} onClick={() => up(i)}>Move up</button> : null}
                  <button type="button" className="quiet small" aria-label={`Remove ${slug}`} onClick={() => setProblems(problems.filter((p) => p !== slug))}>Remove</button></span></li>
            ))}
          </ol>
        ) : null}
        <div className="new">
          <label htmlFor="add">Add a problem by the last part of its address</label>
          <div className="row"><input id="add" list="known" value={adding} placeholder="sum-of-two-numbers" onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
            <button type="button" onClick={add}>Add</button></div>
          <datalist id="known">{known.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}</datalist>
        </div>
        {error ? <Problem>{error}</Problem> : null}
        <div className="row"><button className="primary" disabled={busy}>{contest ? 'Save' : 'Create contest'}</button>
          {contest && contest.people === 0 ? <button type="button" className="quiet" onClick={() => void remove()}>Delete contest</button> : null}</div>
      </form>
    </main>
  );
}

export default function EditContest() {
  const { id } = useParams();
  const { data, error, reload } = useData<Contest>(id ? `/contests/${encodeURIComponent(id)}` : null);
  useTitle(id ? 'Edit contest' : 'New contest');
  if (!id || data) return <Form contest={data ?? null} />;
  return error ? <LoadError error={error} retry={reload} /> : <main className="page"><Skeleton lines={8} /></main>;
}
