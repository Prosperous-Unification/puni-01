import { describe, expect, test } from 'bun:test';
import { judgeStatusFields } from './record-values';
import { isStatusMove, recordStatuses, statusMovesFrom } from './records-schema';

const allowed = new Set([
  '010-draft 020-confirmed',
  '010-draft 040-completed',
  '020-confirmed 010-draft',
  '020-confirmed 030-in-progress',
  '020-confirmed 040-completed',
  '030-in-progress 040-completed',
  '040-completed 030-in-progress',
]);

const pairs = recordStatuses.flatMap((from) => recordStatuses.map((to) => [from, to] as const));

describe('[p10] [smoke] statusMoves', () => {
  test.each(pairs)('the move from %s to %s is allowed only if it is listed', (from, to) => {
    expect(isStatusMove(from, to)).toBe(allowed.has(`${from} ${to}`));
  });

  test.each(recordStatuses)('a record can leave %s, and never stays put by a move', (from) => {
    expect(statusMovesFrom(from).length).toBeGreaterThan(0);
    expect(statusMovesFrom(from)).not.toContain(from);
  });

  test.each(pairs)(
    'the records check names a record moved from %s to %s exactly when the move is not allowed',
    (from, to) => {
      const problems = judgeStatusFields(
        new Map([
          ['prev-status', from],
          ['status', to],
        ]),
      );
      const isNamed = problems.some((problem) => problem.startsWith(`moved from ${from} to ${to}`));
      expect(isNamed).toBe(from !== to && !allowed.has(`${from} ${to}`));
    },
  );

  test('a record filed with a status names no move', () => {
    expect(
      judgeStatusFields(
        new Map([
          ['prev-status', 'none'],
          ['status', '040-completed'],
        ]),
      ),
    ).toEqual([]);
  });
});
