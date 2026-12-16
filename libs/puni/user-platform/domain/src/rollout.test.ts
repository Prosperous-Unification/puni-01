import { describe, expect, test } from 'bun:test';

const now = new Date('2026-12-16T12:00:00Z');
const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);

describe('[p10] the rules of the guided SSO rollout', () => {
  test('moves off and available into each other, refuses off to enforced by name, and leaves enforcement to its own change', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { rolloutMoveRefusalReason } = await import('./index');
    expect(rolloutMoveRefusalReason('off', 'available')).toBeUndefined();
    expect(rolloutMoveRefusalReason('available', 'off')).toBeUndefined();
    expect(rolloutMoveRefusalReason('off', 'enforced')).toBe('rollout-step-skipped');
    expect(rolloutMoveRefusalReason('available', 'enforced')).toBe('enforcement-not-served');
    expect(rolloutMoveRefusalReason('enforced', 'off')).toBe('enforcement-not-served');
  });

  test('a reminder is due on each of its days before the grace date, late after a missed day, and none a day after it', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { dueGraceReminderOf } = await import('./index');
    expect(dueGraceReminderOf(inDays(30), now)).toBeUndefined();
    expect(dueGraceReminderOf(inDays(7.5), now)).toBeUndefined();
    expect(dueGraceReminderOf(inDays(7), now)).toBe(7);
    expect(dueGraceReminderOf(inDays(5), now)).toBe(7);
    expect(dueGraceReminderOf(inDays(2.5), now)).toBe(3);
    expect(dueGraceReminderOf(inDays(0.5), now)).toBe(1);
    expect(dueGraceReminderOf(inDays(-0.5), now)).toBe(0);
    expect(dueGraceReminderOf(inDays(-1.5), now)).toBeUndefined();
  });

  test('asks an unlinked member while available, until a postponement, which holds until the grace date', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isLinkPromptDue } = await import('./index');
    const asked = {
      state: 'available',
      isLinked: false,
      graceDate: undefined,
      postponedAt: undefined,
      now,
    } as const;
    expect(isLinkPromptDue(asked)).toBe(true);
    expect(isLinkPromptDue({ ...asked, state: 'off' })).toBe(false);
    expect(isLinkPromptDue({ ...asked, state: 'enforced' })).toBe(false);
    expect(isLinkPromptDue({ ...asked, isLinked: true })).toBe(false);
    const postponed = { ...asked, postponedAt: inDays(-1) };
    expect(isLinkPromptDue(postponed)).toBe(false);
    expect(isLinkPromptDue({ ...postponed, graceDate: inDays(1) })).toBe(false);
    expect(isLinkPromptDue({ ...postponed, graceDate: inDays(-0.1) })).toBe(true);
  });
});
