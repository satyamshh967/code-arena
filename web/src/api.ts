import { useCallback, useEffect, useRef, useState } from 'react';

export type Role = 'student' | 'setter' | 'organiser';
export type User = { id: string; email: string; name: string | null; role: Role };
export type Me = { user: User | null; github: boolean };
export type Language = 'python' | 'javascript' | 'cpp' | 'java';
export type Verdict = 'accepted' | 'wrong_answer' | 'time_limit' | 'memory_limit' | 'runtime_error' | 'compile_error' | 'judge_error';
export type Submission = {
  id: string; language: Language; createdAt: string; status: 'queued' | 'running' | 'done';
  verdict: Verdict | null; failedTest: number | null;
};
export type SubmissionDetail = Submission & { cpuMs: number | null; memoryKb: number | null; message: string | null; ahead: number | null };
export type Sample = { input: string; expected: string };
export type Problem = {
  slug: string; title: string; statement: string; published: boolean; canEdit: boolean;
  timeLimitMs: number; memoryLimitMb: number; samples: Sample[];
};
export type ProblemSource = {
  title: string; statement: string; timeLimitMs: number; memoryLimitMb: number; tests: (Sample & { sample: boolean })[];
  referenceLanguage: Language; referenceSource: string;
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = void>(path: string, method = 'GET', body?: unknown, headers = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method, signal: AbortSignal.timeout(20_000),
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? null : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'We cannot reach the server. Check your connection, then try again.');
  }
  if (res.status === 204) return undefined as T;
  // A proxy in front of the server may answer with something else than JSON
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new ApiError(res.status, json?.error?.message ?? 'Something went wrong. Try again in a minute.');
  return json;
}

// The first page's problem is asked for at once, instead of after the page's code and the account have arrived
const first = /^\/problems\/[\w-]+$/.exec(location.pathname)?.[0];
const early = first ? { path: first, answer: api<unknown>(first) } : null;
early?.answer.catch(() => {}); // reported when the page asks for it
let earlyUsed = false;
function load<T>(path: string): Promise<T> {
  if (path !== early?.path || earlyUsed) return api<T>(path);
  earlyUsed = true;
  return early.answer as Promise<T>;
}

/** Loads `path`, and again when it changes, when `reload` is called, or `every` so many seconds. A null path loads nothing. */
export function useData<T>(path: string | null, every?: number) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: ApiError }>({ path });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    // Waits for the answer before it asks again, so a slow server is not flooded
    const next = () => { if (current && every) timer = setTimeout(() => setRound((n) => n + 1), every * 1000); };
    load<T>(path).then((data) => current && setState({ path, data }), (error) => current && setState((s) => ({ ...(s.path === path && s), path, error }))).then(next);
    return () => { current = false; clearTimeout(timer); };
  }, [path, round, every]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const shown: { data?: T; error?: ApiError } = state.path === path ? state : {};
  return { data: shown.data, error: shown.error, reload };
}

/** One key for one piece of content: trying again after a lost connection cannot send it twice. Call `done` when it arrived. */
export function useAttempt() {
  const last = useRef({ content: '', key: '' });
  return {
    headers(content: string) {
      if (last.current.content !== content || !last.current.key) last.current = { content, key: crypto.randomUUID() };
      return { 'Idempotency-Key': last.current.key };
    },
    done() { last.current = { content: '', key: '' }; },
  };
}

// Private windows can refuse storage. The page must still work.
export const store = {
  get(key: string) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* not kept */ } },
  /** Contest code must not wait for the next person at a shared computer. What never reached the server stays. */
  clearContests() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (/^draft:\d+:\d+:/.test(key) && !key.endsWith(':unsent') && !localStorage.getItem(`${key}:unsent`)) localStorage.removeItem(key);
      }
    } catch { /* nothing was kept */ }
  },
};
