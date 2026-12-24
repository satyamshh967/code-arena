import { useEffect, useMemo, useState } from 'react';
import { store, useData } from './api.ts';

export type Question = {
  id: string; position: number | null; question: string | null; answer: string | null; public: boolean; mine: boolean | null;
  createdAt: string; answeredAt: string | null; name: string | null;
};
export type ContestProblem = {
  position: number; slug: string; title: string; published: boolean; checked?: boolean; minute: number | null; tries: number; pending: number;
};
export type Contest = {
  id: string; title: string; description: string; startsAt: string; endsAt: string; freezeMinutes: number; revealed: boolean; now: string;
  phase: 'before' | 'running' | 'over'; frozen: boolean; registered: boolean; people: number; canManage: boolean; failed?: number;
  questions: Question[]; problems: ContestProblem[] | null;
};

export const letter = (position: number) => String.fromCharCode(64 + position);
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const useContest = (id: string) => useData<Contest>(`/contests/${encodeURIComponent(id)}`, 10);

const two = (n: number) => String(n).padStart(2, '0');
function duration(seconds: number) {
  const [d, h, m] = [Math.floor(seconds / 86_400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60];
  return d ? `${d} d ${h} h` : `${h}:${two(m)}:${two(seconds % 60)}`;
}

/** Counts down on the server's clock, because the one in a lab computer can be wrong. */
export function Clock({ contest, reload }: { contest: Contest; reload: () => void }) {
  const skew = useMemo(() => Date.parse(contest.now) - Date.now(), [contest.now]);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const left = Math.ceil((Date.parse(contest.phase === 'before' ? contest.startsAt : contest.endsAt) - Date.now() - skew) / 1000);
  const passed = left <= 0;
  useEffect(() => { if (passed && contest.phase !== 'over') reload(); }, [passed, contest.phase, reload]);
  if (contest.phase === 'over') return <span className="clock">Contest over</span>;
  return <span className="clock" role="timer">{contest.phase === 'before' ? 'Starts in ' : 'Ends in '}<b>{duration(Math.max(0, left))}</b></span>;
}

/** The newest answer or announcement this browser has not shown yet. */
export function useNews(contest: Contest | undefined) {
  const [, redraw] = useState(0);
  const key = `seen:contest:${contest?.id}`;
  const newest = contest?.canManage ? undefined
    : contest?.questions.filter((q) => q.answeredAt).sort((a, b) => Date.parse(b.answeredAt!) - Date.parse(a.answeredAt!))[0];
  const at = newest?.answeredAt ?? '';
  return { news: at > (store.get(key) ?? '') ? newest : undefined, markSeen: () => { store.set(key, at); redraw((n) => n + 1); } };
}
