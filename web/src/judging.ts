import { useEffect, useState } from 'react';
import { api, ApiError, type SubmissionDetail } from './api.ts';

/** Follows a submission until it has a verdict. A lost connection only delays it. */
export function useVerdict(id: string | null): SubmissionDetail | null {
  const [shown, setShown] = useState<SubmissionDetail | null>(null);
  useEffect(() => {
    if (!id) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const started = Date.now();
    const look = async () => {
      let again = true;
      try {
        const s = await api<SubmissionDetail>(`/submissions/${id}`);
        if (!current) return;
        setShown(s);
        again = s.status !== 'done';
      } catch (err) {
        again = !(err instanceof ApiError && [401, 404].includes(err.status));
      }
      if (current && again) timer = setTimeout(look, Date.now() - started < 10_000 ? 500 : 1500);
    };
    void look();
    return () => { current = false; clearTimeout(timer); };
  }, [id]);
  return shown?.id === id ? shown : null;
}

export const waiting = (s: SubmissionDetail | null) =>
  s?.status === 'running' ? 'Running the tests…'
    : s?.ahead ? `In the queue, ${s.ahead} ahead of you…` : 'In the queue…';
