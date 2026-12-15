import { describe, expect, test } from 'bun:test';

const everyOtherWay = ['password', 'google', 'github', 'microsoft', 'passkey'] as const;

describe('[p10] the ways in the sign-in page offers for the lookup of an address', () => {
  test('outside an organization with a rollout, every way but an organization sign-in', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signInMethodsOf } = await import('./sign-in-methods');

    for (const isAnotherWayChosen of [false, true]) {
      expect(signInMethodsOf({ signIn: 'any' }, { isAnotherWayChosen })).toEqual(everyOtherWay);
    }
  });

  test("where the organization's sign-in is available, it and another way, which opens the rest", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signInMethodsOf } = await import('./sign-in-methods');
    const available = { signIn: 'sso', connection: 'c1', rollout: 'available' } as const;

    expect(signInMethodsOf(available, { isAnotherWayChosen: false })).toEqual([
      'sso',
      'another-way',
    ]);
    expect(signInMethodsOf(available, { isAnotherWayChosen: true })).toEqual([
      'sso',
      ...everyOtherWay,
    ]);
  });

  test("where it is enforced, only the organization's sign-in and the link-only path", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signInMethodsOf } = await import('./sign-in-methods');
    const enforced = { signIn: 'sso', connection: 'c1', rollout: 'enforced' } as const;

    for (const isAnotherWayChosen of [false, true]) {
      expect(signInMethodsOf(enforced, { isAnotherWayChosen })).toEqual(['sso', 'link-only']);
    }
  });
  test('where the lookup refuses since no one connection is named, none', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signInMethodsOf } = await import('./sign-in-methods');
    const refused = {
      signIn: 'none',
      error: 'sso-connection-undecided',
      error_description: "ask your organization's admin to name one",
    } as const;

    for (const isAnotherWayChosen of [false, true]) {
      expect(signInMethodsOf(refused, { isAnotherWayChosen })).toEqual([]);
    }
  });
});
