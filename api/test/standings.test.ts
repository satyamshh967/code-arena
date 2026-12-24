import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Attempt, standings } from '../src/standings.ts';

const people = [{ id: '1', name: 'Asha' }, { id: '2', name: 'Ben' }, { id: '3', name: 'Chen' }];
const at = (userId: string, position: number, minute: number, verdict: string | null, more: Partial<Attempt> = {}): Attempt =>
  ({ userId, position, minute, verdict, onSample: false, late: false, unfinished: verdict === null, ...more });
const short = (rows: ReturnType<typeof standings>) => rows.map((r) => [r.rank, r.name, r.solved, r.penalty]);

test('more problems win, then less penalty, and equal scores share a rank', () => {
  const rows = standings(people, [
    at('1', 1, 10, 'accepted'),
    at('2', 1, 5, 'wrong_answer'), at('2', 1, 9, 'accepted'), at('2', 2, 30, 'accepted'),
    at('3', 2, 10, 'accepted'),
  ], 2, false);
  assert.deepEqual(short(rows), [[1, 'Ben', 2, 59], [2, 'Asha', 1, 10], [2, 'Chen', 1, 10]]);
});

test('only real wrong attempts before the first success cost time', () => {
  const [row] = standings(people.slice(0, 1), [
    at('1', 1, 1, 'compile_error'), at('1', 1, 2, 'judge_error'), at('1', 1, 3, 'wrong_answer', { onSample: true }),
    at('1', 1, 4, 'time_limit'), at('1', 1, 5, 'accepted'), at('1', 1, 6, 'wrong_answer'), at('1', 1, 7, null),
    at('1', 2, 8, 'wrong_answer'),
  ], 2, false);
  assert.deepEqual([row!.solved, row!.penalty], [1, 25]);
  assert.deepEqual(row!.cells, [{ minute: 5, tries: 1, pending: 0 }, { minute: null, tries: 1, pending: 0 }]);
});

test('a frozen leaderboard shows late attempts as pending, whatever their verdict', () => {
  const late = { late: true };
  const attempts = [at('1', 1, 5, 'accepted'), at('1', 2, 50, 'accepted', late), at('2', 1, 51, 'wrong_answer', late), at('2', 1, 52, null, late)];
  const frozen = standings(people, attempts, 2, true);
  assert.deepEqual(short(frozen), [[1, 'Asha', 1, 5], [2, 'Ben', 0, 0], [2, 'Chen', 0, 0]]);
  assert.deepEqual(frozen[0]!.cells[1], { minute: null, tries: 0, pending: 1 });
  assert.deepEqual(frozen[1]!.cells[0], { minute: null, tries: 0, pending: 2 });
  assert.equal(standings(people, attempts, 2, false)[0]!.solved, 2);
});
