/** Minutes added for each wrong attempt before a problem is solved. */
export const PENALTY = 20;

export type Attempt = {
  userId: string; position: number;
  /** Since the start of the contest */
  minute: number;
  /** Null while it is being judged */
  verdict: string | null;
  /** Waiting for a first verdict, or for a new one */
  unfinished: boolean;
  /** Failed on a test that students can see */
  onSample: boolean;
  /** Sent after the leaderboard froze */
  late: boolean;
};
export type Cell = { minute: number | null; tries: number; pending: number };
export type Row = { rank: number; id: string; name: string; solved: number; penalty: number; cells: Cell[] };

/** These cost nothing: the program never ran on a hidden test, or the judge was to blame. */
const free = (a: Attempt) => a.onSample || a.verdict === 'compile_error' || a.verdict === 'judge_error';

/**
 * The leaderboard, worked out from every attempt in the order they were sent. Nothing is counted up and stored,
 * so a rejudge cannot leave an old score behind. `hideLate` shows late attempts as pending.
 */
export function standings(people: { id: string; name: string }[], attempts: Attempt[], problems: number, hideLate: boolean): Row[] {
  const rows = new Map(people.map((p) => [p.id, {
    rank: 0, id: p.id, name: p.name, solved: 0, penalty: 0,
    cells: Array.from({ length: problems }, (): Cell => ({ minute: null, tries: 0, pending: 0 })),
  }]));
  for (const a of attempts) {
    const row = rows.get(a.userId);
    const cell = row?.cells[a.position - 1];
    if (!row || !cell || cell.minute !== null) continue;
    if (a.verdict === null || (hideLate && a.late)) cell.pending++;
    else if (a.verdict === 'accepted') {
      cell.minute = a.minute;
      cell.pending = 0;
      row.solved++;
      row.penalty += a.minute + cell.tries * PENALTY;
    } else if (!free(a)) cell.tries++;
  }
  const sorted = [...rows.values()].sort((a, b) => b.solved - a.solved || a.penalty - b.penalty || a.name.localeCompare(b.name) || Number(a.id) - Number(b.id));
  sorted.forEach((row, i) => {
    const above = sorted[i - 1];
    row.rank = above && above.solved === row.solved && above.penalty === row.penalty ? above.rank : i + 1;
  });
  return sorted;
}
