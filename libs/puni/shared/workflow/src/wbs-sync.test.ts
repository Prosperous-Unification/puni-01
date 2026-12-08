import { describe, expect, test } from 'bun:test';
import type { PuniTaskAttempt } from './contract';
import { planWbsSync, type PuniSyncSource } from './wbs-sync';

const actor = { kind: 'person', id: 'p' } as const;
const at = (minute: number) => `2031-04-05T10:${String(minute).padStart(2, '0')}:00.000Z`;
const ms = (minute: number) => Date.parse(at(minute));

/** A run whose task `check` does the step `check` and has `attempts`, finished when `finished`. */
function stateOf(
  attempts: PuniTaskAttempt[],
  finished?: unknown,
  wbsSync?: PuniSyncSource['wbsSync'],
) {
  const state: PuniSyncSource = {
    runId: 'r1',
    finishedTasks: finished === undefined ? [] : ['check'],
    attempts: { check: attempts, plumbing: [{ number: 1, startedAt: at(0), actor }] },
    ...(wbsSync === undefined ? {} : { wbsSync }),
  };
  return state;
}

const plan = (state: PuniSyncSource) =>
  planWbsSync(state, 'wi', { check: { code: 'check', title: 'Check' } }, (code) => `id-${code}`);
const node = { workItemId: 'wi', stepId: 'id-check' };

describe('[p20] planning a sync to the WBS', () => {
  test('a blocked attempt ends cancelled with the node blocked; the next attempt clears it', () => {
    const attempts: PuniTaskAttempt[] = [
      { number: 1, startedAt: at(1), endedAt: at(2), outcome: 'blocked', actor, reason: 'sign it' },
      { number: 2, startedAt: at(3), endedAt: at(4), outcome: 'continued', actor },
      { number: 3, startedAt: at(5), actor },
    ];

    expect(plan(stateOf(attempts))).toEqual({
      commands: [
        { kind: 'startAttempt', ...node, at: ms(1), reference: 'puni run r1 task check attempt 1' },
        { kind: 'endAttempt', ...node, outcome: 'cancelled', at: ms(2), note: 'sign it' },
        { kind: 'setStepBlocked', ...node, isBlocked: true },
        { kind: 'setStepBlocked', ...node, isBlocked: false },
        { kind: 'startAttempt', ...node, at: ms(3), reference: 'puni run r1 task check attempt 2' },
        { kind: 'endAttempt', ...node, outcome: 'succeeded', at: ms(4) },
        { kind: 'startAttempt', ...node, at: ms(5), reference: 'puni run r1 task check attempt 3' },
      ],
      marks: { check: { started: 3, ended: 2, blocked: false, done: false } },
    });
  });

  test('after a sync, only what changed is posted: the open attempt ending, then done', () => {
    const synced = { check: { started: 1, ended: 0, blocked: false, done: false } };
    const attempts: PuniTaskAttempt[] = [
      { number: 1, startedAt: at(1), endedAt: at(2), outcome: 'failed', actor, reason: 'x' },
      { number: 2, startedAt: at(3), endedAt: at(4), outcome: 'succeeded', actor },
    ];

    expect(plan(stateOf(attempts, 'ok', synced)).commands).toEqual([
      { kind: 'endAttempt', ...node, outcome: 'failed', at: ms(2), note: 'x' },
      { kind: 'startAttempt', ...node, at: ms(3), reference: 'puni run r1 task check attempt 2' },
      { kind: 'endAttempt', ...node, outcome: 'succeeded', at: ms(4) },
      { kind: 'setProgress', ...node, state: 'done' },
    ]);
    const done = { check: { started: 2, ended: 2, blocked: false, done: true } };
    expect(plan(stateOf(attempts, 'ok', done)).commands).toEqual([]);
  });
});
