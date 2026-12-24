import { useEffect, useRef, useState } from 'react';
import { Statement } from './Statement.tsx';
import { Link, useBlocker, useParams } from 'react-router';
import { api, type Language, type ProblemSource, type SubmissionDetail, useData } from './api.ts';
import Editor from './Editor.tsx';
import { useVerdict, waiting } from './judging.ts';
import { LANGUAGES, LoadError, Problem, Skeleton, useTitle, VerdictLabel } from './ui.tsx';

type Loaded = ProblemSource & { slug: string; published: boolean; checkId: string | null };

function Form({ loaded, reload }: { loaded: Loaded; reload: () => void }) {
  const { slug, published, checkId, ...source } = loaded;
  const [form, setForm] = useState<ProblemSource>(source);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [only, setOnly] = useState(false); // check, but keep it hidden
  const [check, setCheck] = useState<string | null>(null);
  const result = useVerdict(check ?? checkId);
  const checking = check !== null && result?.status !== 'done';
  const locked = published || busy || checking;
  const set = (change: Partial<ProblemSource>) => { setForm((f) => ({ ...f, ...change })); setDirty(true); setNote(''); setCheck(null); };
  const setTest = (i: number, change: Partial<ProblemSource['tests'][number]>) => set({ tests: form.tests.map((t, n) => (n === i ? { ...t, ...change } : t)) });

  useBlocker(() => dirty && !window.confirm('Leave without saving your changes?'));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNote('');
    try { await work(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  const save = async () => { await api(`/problems/${slug}`, 'PUT', form); setDirty(false); };
  const post = <T,>(action: string) => api<T>(`/problems/${slug}/${action}`, 'POST');

  // The second half of "Check and publish", once the verdict is in
  const publishing = useRef(false);
  const accepted = !only && check !== null && result?.verdict === 'accepted';
  useEffect(() => {
    if (!accepted || publishing.current) return;
    publishing.current = true;
    void run(async () => { await post('publish'); reload(); }).finally(() => { publishing.current = false; });
  }, [accepted]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="page wide">
      <h1>{form.title || 'Untitled'}</h1>
      {published ? (
        <p className="notice row"><span>This problem is published. Students would see changes at once, so unpublish it before you edit.</span>
          <Link to={`/problems/${slug}`}>View it</Link>
          <button disabled={busy} onClick={() => void run(async () => { await post('unpublish'); reload(); })}>Unpublish</button></p>
      ) : null}
      <fieldset disabled={locked}>
        <div className="fields">
          <div className="grow"><label htmlFor="title">Title</label><input id="title" value={form.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} /></div>
          <div><label htmlFor="time">Time limit (ms)</label><input id="time" type="number" min={100} max={10000} step={100} value={form.timeLimitMs || ''} onChange={(e) => set({ timeLimitMs: e.target.valueAsNumber || 0 })} /></div>
          <div><label htmlFor="memory">Memory limit (MB)</label><input id="memory" type="number" min={16} max={512} value={form.memoryLimitMb || ''} onChange={(e) => set({ memoryLimitMb: e.target.valueAsNumber || 0 })} /></div>
        </div>

        <h2>Statement</h2>
        <div className="sides">
          <div><label htmlFor="statement">Text, written in Markdown</label>
            <textarea id="statement" rows={16} value={form.statement} maxLength={100000} onChange={(e) => set({ statement: e.target.value })}
              placeholder={'Say what to compute.\n\n### Input\n\n### Output'} /></div>
          <div><p className="label">What students see</p><div className="prose preview"><Statement>{form.statement || '*Nothing yet*'}</Statement></div></div>
        </div>

        <h2>Tests</h2>
        <p>Samples are shown to students and run first. All other tests stay hidden.</p>
        {form.tests.map((t, i) => (
          <section className="test" key={i} aria-label={`Test ${i + 1}`}>
            <div className="row"><h3>Test {i + 1}</h3>
              <label className="check"><input type="checkbox" checked={t.sample} onChange={(e) => setTest(i, { sample: e.target.checked })} />Sample</label>
              <button className="quiet small" aria-label={`Remove test ${i + 1}`} onClick={() => set({ tests: form.tests.filter((_, n) => n !== i) })}>Remove</button></div>
            <div className="sides">
              <div><label htmlFor={`in${i}`}>Input</label><textarea id={`in${i}`} className="mono" rows={3} value={t.input} onChange={(e) => setTest(i, { input: e.target.value })} /></div>
              <div><label htmlFor={`out${i}`}>Expected output</label><textarea id={`out${i}`} className="mono" rows={3} value={t.expected} onChange={(e) => setTest(i, { expected: e.target.value })} /></div>
            </div>
          </section>
        ))}
        <button disabled={form.tests.length >= 100} onClick={() => set({ tests: [...form.tests, { input: '', expected: '', sample: form.tests.length === 0 }] })}>Add a test</button>

        <h2>Reference solution</h2>
        <p>It must pass every test before the problem can be published. Students never see it.</p>
        <label htmlFor="language">Language</label>
        <select id="language" value={form.referenceLanguage} onChange={(e) => set({ referenceLanguage: e.target.value as Language })}>
          {Object.entries(LANGUAGES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </fieldset>
      <Editor key={`${form.referenceLanguage}${locked}`} label="Reference solution" language={form.referenceLanguage} initial={form.referenceSource} readOnly={locked}
        onChange={(referenceSource) => set({ referenceSource })} />

      {published ? null : (
        <div className="actions">
          <div className="row">
            <button className="primary" disabled={locked} onClick={() => void run(async () => { await save(); setOnly(false); setCheck((await post<{ id: string }>('check')).id); })}>Check and publish</button>
            <button disabled={locked} title="For a contest: students see it when the contest starts" onClick={() => void run(async () => { await save(); setOnly(true); setCheck((await post<{ id: string }>('check')).id); })}>Check only</button>
            <button disabled={locked || !dirty} onClick={() => void run(async () => { await save(); setNote('Draft saved.'); })}>Save draft</button>
          </div>
          <div role="status">
            {note ? <p>{note}</p> : checking ? <p className="judging">{waiting(result)}</p> : result?.status === 'done' && !dirty ? <CheckResult result={result} /> : dirty ? <p className="muted">Not saved yet</p> : null}
          </div>
          {error ? <Problem>{error}</Problem> : null}
        </div>
      )}
    </main>
  );
}

const CheckResult = ({ result }: { result: SubmissionDetail }) => (
  <>
    <p className="row"><span>Reference solution:</span><VerdictLabel verdict={result.verdict!} />{result.failedTest ? <span>on test {result.failedTest}, counting samples first</span> : null}</p>
    {result.message ? <pre tabIndex={0}>{result.message}</pre> : null}
  </>
);

export default function EditProblem() {
  const slug = useParams().slug!;
  const { data, error, reload } = useData<Loaded>(`/problems/${encodeURIComponent(slug)}/source`);
  useTitle(data ? `Edit ${data.title}` : undefined);
  if (data) return <Form key={`${slug}${data.published}`} loaded={data} reload={reload} />;
  return error ? <LoadError error={error} retry={reload} /> : <main className="page"><Skeleton lines={8} /></main>;
}
