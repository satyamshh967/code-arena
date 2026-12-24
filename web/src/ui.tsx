import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { api, type ApiError, type Language, type Me, store, type Verdict } from './api.ts';

export const MeContext = createContext<Me & { reload: () => void }>({ user: null, github: false, reload() {} });
export const useMe = () => useContext(MeContext);

/** On phones the header has no room for it, so it is on the page behind the name. */
export function SignOut() {
  // Loading the page again leaves nothing of this person behind, such as code that is still being saved
  const leave = () => { store.clearContests(); location.assign('/'); };
  return <button className="quiet" onClick={() => void api('/auth/signout', 'POST').then(leave, () => location.reload())}>Sign out</button>;
}

export const LANGUAGES: Record<Language, string> = { python: 'Python 3', cpp: 'C++', java: 'Java', javascript: 'JavaScript' };

const VERDICTS: Record<Verdict, [string, string]> = {
  accepted: ['Accepted', 'good'], wrong_answer: ['Wrong answer', 'bad'], time_limit: ['Time limit exceeded', 'warn'],
  memory_limit: ['Memory limit exceeded', 'warn'], runtime_error: ['Runtime error', 'bad'],
  compile_error: ['Compile error', 'warn'], judge_error: ['The judge had a problem', 'muted'],
};
const ICONS = {
  good: 'M5 12.5l4.5 4.5L19 7.5', bad: 'M7 7l10 10M17 7L7 17', warn: 'M12 6v7M12 17v.5', muted: 'M6 12h12',
};
export const Icon = ({ kind }: { kind: keyof typeof ICONS }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[kind]} /></svg>
);
export function VerdictLabel({ verdict }: { verdict: Verdict }) {
  const [label, tone] = VERDICTS[verdict];
  return <span className={`verdict ${tone}`}><Icon kind={tone as keyof typeof ICONS} />{label}</span>;
}

export function useTitle(title: string | undefined) {
  useEffect(() => { document.title = title ? `${title} · CodeArena` : 'CodeArena'; }, [title]);
}

export const Problem = ({ children }: { children: ReactNode }) => <p className="error" role="alert"><Icon kind="warn" /><span>{children}</span></p>;

export function LoadError({ error, retry }: { error: ApiError; retry: () => void }) {
  return (
    <main className="page narrow">
      <h1>{error.status === 404 ? 'Not found' : 'This did not load'}</h1>
      <p role="alert">{error.status === 404 ? 'There is nothing at this address, or your account cannot open it.' : error.message}</p>
      <p className="row">
        {error.status === 404 ? null : <button className="primary" onClick={retry}>Try again</button>}
        <a href="/">See all problems</a>
      </p>
    </main>
  );
}

export const Skeleton = ({ lines = 5 }: { lines?: number }) => (
  <div className="skeleton" role="status" aria-label="Loading">{Array.from({ length: lines }, (_, i) => <i key={i} />)}</div>
);
