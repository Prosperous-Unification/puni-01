import { describe, expect, test } from 'bun:test';
import type { PuniRolloutState } from '@puni-monorepo/user-platform-ports';
import type { PuniEnforcementScopePorts } from './enforcement-scope';

/** people.example is verified by `first`, whose rollout is `rollout`. */
function portsOf(rollout: PuniRolloutState): PuniEnforcementScopePorts {
  return {
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve(
          domain === 'people.example'
            ? { organization: 'first', domain, challenge: 'challenge-1', state: 'verified' }
            : undefined,
        ),
    },
    rollouts: {
      stateOf: (organization) => Promise.resolve(organization === 'first' ? rollout : 'off'),
    },
  };
}

describe('[p10] the scope of enforced SSO', () => {
  test('refuses by name every way in but the identity provider for an address at an enforcing domain', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { enforcementRefusal } = await import('./enforcement-scope');
    expect(await enforcementRefusal(portsOf('enforced'), 'Ada@People.Example')).toEqual({
      error: 'sso-required',
      error_description: expect.stringContaining('people.example') as string,
    });
  });

  test.each([
    ['the rollout is off', 'off', 'ada@people.example'],
    ['the rollout is available', 'available', 'ada@people.example'],
    ['the domain is held by nobody', 'enforced', 'ada@elsewhere.example'],
    ['the address is below the domain', 'enforced', 'ada@sub.people.example'],
  ] as const)('refuses nothing where %s', async (_name, rollout, address) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { enforcementRefusal } = await import('./enforcement-scope');
    expect(await enforcementRefusal(portsOf(rollout), address)).toBeUndefined();
  });
});
