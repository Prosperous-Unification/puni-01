import { describe, expect, test } from 'bun:test';
import type { PuniDomainClaim, PuniRolloutState } from '@puni-monorepo/user-platform-ports';
import type { PuniHomeRealmPorts } from './home-realm';

interface World {
  readonly rollout?: PuniRolloutState;
  readonly discoveryConnection?: string | undefined;
  /** The organization of each connection. */
  readonly connections?: Readonly<Record<string, string>>;
}

/** people.example is verified by `first`; every read is recorded. */
function openMemory(world: World = {}) {
  const {
    rollout = 'enforced',
    connections = { 'connection-1': 'first', 'connection-2': 'second' },
  } = world;
  const discoveryConnection =
    'discoveryConnection' in world ? world.discoveryConnection : 'connection-1';
  const reads: string[] = [];
  const claim: PuniDomainClaim = {
    organization: 'first',
    domain: 'people.example',
    challenge: 'challenge-1',
    state: 'verified',
    discoveryConnection,
  };
  const ports: PuniHomeRealmPorts = {
    domainClaims: {
      verifiedClaimOf: (domain) => {
        reads.push(`claim ${domain}`);
        return Promise.resolve(domain === claim.domain ? claim : undefined);
      },
    },
    rollouts: {
      stateOf: (organization) => {
        reads.push(`rollout ${organization}`);
        return Promise.resolve(organization === 'first' ? rollout : 'off');
      },
    },
    ssoConnections: {
      byId: (id) => {
        reads.push(`connection ${id}`);
        const organization = connections[id];
        return Promise.resolve(organization === undefined ? undefined : { id, organization });
      },
    },
  };
  return { ports, reads };
}

async function lookUp(world: World, address: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { lookUpHomeRealm } = await import('./home-realm');
  const memory = openMemory(world);
  return { ...memory, realm: await lookUpHomeRealm(memory.ports, address) };
}

describe('[p10] the email-first lookup', () => {
  test.each(['available', 'enforced'] as const)(
    'sends an address at the domain to its one discovery connection while the rollout is %s',
    async (rollout) => {
      const { realm } = await lookUp({ rollout }, 'Ada@People.example');
      expect(realm).toEqual({ signIn: 'sso', connection: 'connection-1', rollout });
    },
  );

  test.each([
    ['the rollout is off', { rollout: 'off' }, 'ada@people.example'],
    [
      'no connection is named for discovery',
      { discoveryConnection: undefined },
      'ada@people.example',
    ],
    ['the named connection is gone', { discoveryConnection: 'connection-9' }, 'ada@people.example'],
    [
      'the named connection is of another organization',
      { discoveryConnection: 'connection-2' },
      'ada@people.example',
    ],
    ['no organization holds the domain', {}, 'ada@elsewhere.example'],
    ['the address has no domain', {}, 'ada'],
  ] as const)('sends anywhere where %s', async (_name, world: World, address) => {
    expect((await lookUp(world, address)).realm).toEqual({ signIn: 'any' });
  });

  test('reads nothing of the person, so every address at one domain is answered alike', async () => {
    const known = await lookUp({}, 'ada@people.example');
    const unknown = await lookUp({}, 'nobody-at-all@people.example');
    expect(unknown.realm).toEqual(known.realm);
    expect(unknown.reads).toEqual(known.reads);
    expect(known.reads).toEqual([
      'claim people.example',
      'rollout first',
      'connection connection-1',
    ]);
  });

  test('gives the link-only sign-in a connection only while the organization enforces SSO', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { linkOnlyConnectionOf } = await import('./home-realm');
    const enforced = openMemory({ rollout: 'enforced' });
    expect(await linkOnlyConnectionOf(enforced.ports, 'ada@people.example')).toBe('connection-1');
    const available = openMemory({ rollout: 'available' });
    expect(await linkOnlyConnectionOf(available.ports, 'ada@people.example')).toBeUndefined();
  });
});
