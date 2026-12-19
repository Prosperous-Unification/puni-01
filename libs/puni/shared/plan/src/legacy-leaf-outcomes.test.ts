import { describe, expect, test } from 'bun:test';
import { legacyLeafOutcomeOf, legacyLeafTries } from './legacy-leaf-outcomes';
import { triesPerLeaf } from './leaf-schedule';

describe('[p20] a legacy leaf journal entry is read by the rule that wrote it', () => {
  test('one ordinary refusal below the tries is one known refusal and no stop', () => {
    expect(legacyLeafOutcomeOf({ state: 'failed', failures: 1 })).toEqual({
      refusals: { kind: 'known', count: 1 },
      isStopped: false,
    });
  });

  test('a failed entry at the tries is stopped with an indeterminate refusal count', () => {
    expect(legacyLeafOutcomeOf({ state: 'failed', failures: legacyLeafTries })).toEqual({
      refusals: { kind: 'indeterminate' },
      isStopped: true,
    });
  });

  test('a stored count at the tries on an entry not failed is indeterminate and not stopped', () => {
    expect(legacyLeafOutcomeOf({ state: 'done', failures: legacyLeafTries })).toEqual({
      refusals: { kind: 'indeterminate' },
      isStopped: false,
    });
  });

  test('a pending entry is neither refused nor stopped', () => {
    expect(legacyLeafOutcomeOf({ state: 'started', failures: 0 })).toEqual({
      refusals: { kind: 'known', count: 0 },
      isStopped: false,
    });
  });

  test('the scheduler takes its tries from the legacy rule', () => {
    expect(triesPerLeaf).toBe(legacyLeafTries);
  });
});
