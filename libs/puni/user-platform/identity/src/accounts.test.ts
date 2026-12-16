import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniAddressProofPorts } from './accounts';

const at = new Date('2026-12-15T06:00:00Z');

const grantOf = (id: string, more: Partial<PuniGrant> = {}): PuniGrant => ({
  id: `grant_${id}`,
  kind: 'delegation',
  organization: 'first',
  person: 'ada',
  scopes: [],
  targets: [],
  audience: 'https://mcp.example',
  depth: 0,
  asThemself: false,
  version: 1,
  expiresAt: at,
  idleUntil: at,
  state: 'active',
  ...more,
});

interface World {
  isVerified: boolean;
  organizations: string[];
  accounts: Record<string, string>;
  passkeys: string[];
  sessions: string[];
  linkIntents: string[];
  grants: PuniGrant[];
  counter: number;
  signInsEnded: number;
  password: string;
  /** The organization that holds the domain of Ada's address verified. */
  holder?: string;
  /** The organizations Ada joined by their join policy. */
  joined: string[];
}

/** Ada's account, with grants made from each session, one made from none and one of Eve's. */
const account = (isVerified: boolean): World => ({
  isVerified,
  organizations: ['second', 'first'],
  accounts: { 'account-1': 'credential', 'account-2': 'github' },
  passkeys: ['passkey-1'],
  sessions: ['session-2', 'session-1'],
  linkIntents: ['intent-1'],
  grants: [
    grantOf('self', { kind: 'self', session: 'session-1' }),
    grantOf('root', { organization: 'third', session: 'session-2' }),
    grantOf('child', { organization: 'third', parent: 'grant_root', depth: 1 }),
    grantOf('loose', { organization: 'fourth' }),
    grantOf('other', { person: 'eve', session: 'session-9' }),
  ],
  counter: 6,
  signInsEnded: 0,
  password: 'old',
  joined: [],
});

/**
 * Ports over memory, in which a run that rejects is undone. `onStep` is told of each step before it
 * is taken, and may change the world as another transaction would.
 */
function openMemory(start: World, onStep: (step: string, world: World) => void = () => undefined) {
  let world = start;
  const steps: string[] = [];
  const take = <T>(step: string, answer: () => T): Promise<T> => {
    steps.push(step);
    onStep(step, world);
    return Promise.resolve().then(answer);
  };
  const active = () => world.grants.filter(({ state }) => state === 'active');
  const ports: PuniAddressProofPorts = {
    transactionRunner: {
      async run(work) {
        const before = structuredClone(world);
        try {
          return await work(undefined);
        } catch (cause) {
          steps.push('roll back');
          // What another transaction did meanwhile stays.
          const { grants, organizations } = world;
          const added = grants.filter(({ id }) => !before.grants.some((each) => each.id === id));
          world = { ...before, organizations, grants: [...before.grants, ...added] };
          throw cause;
        }
      },
    },
    locks: { lock: (key) => take(`lock ${key}`, () => undefined) },
    people: {
      byId: (id) =>
        Promise.resolve({
          id,
          name: 'Ada',
          email: 'ada@people.example',
          emailVerified: world.isVerified,
        }),
    },
    ssoConnections: {
      idsOfOrganization: (organization) => Promise.resolve([`sso-${organization}`]),
    },
    feedEvents: { queue: (event) => take(`queue ${event.kind} ${event.topic}`, () => undefined) },
    memberships: {
      ofPerson: (person) =>
        Promise.resolve(
          world.organizations.map((organization) => ({ organization, person, role: 'member' })),
        ),
    },
    grants: {
      activeOfPerson: (person) =>
        Promise.resolve(active().filter((each) => each.person === person)),
      activeChildrenOf: (parents) =>
        Promise.resolve(
          active().filter(({ parent }) => parent !== undefined && parents.includes(parent)),
        ),
      ancestorsOf: (id) => {
        const ancestors: PuniGrant[] = [];
        let next = world.grants.find((grant) => grant.id === id)?.parent;
        while (next !== undefined) {
          const found = world.grants.find((grant) => grant.id === next);
          if (found !== undefined) ancestors.push(found);
          next = found?.parent;
        }
        return Promise.resolve(ancestors);
      },
      replace: (grant) =>
        take(`revoke ${grant.id}`, () => {
          const stored = world.grants.find(({ id }) => id === grant.id);
          if (stored?.version !== grant.version - 1) return 'stale';
          world.grants = world.grants.map((each) => (each.id === grant.id ? grant : each));
          return 'replaced';
        }),
    },
    signInCounter: {
      read: () => Promise.resolve(world.counter),
      raise: () => take('raise the counter', () => (world.counter += 1)),
      endedOf: () => Promise.resolve(world.signInsEnded),
      recordEnd: ({ signInNumber, among, marksVerified }) =>
        take(`write the person, ${among}`, () => {
          if (among === 'never-verified' && world.isVerified) return 'unmatched';
          world.signInsEnded = signInNumber;
          if (marksVerified) world.isVerified = true;
          return 'recorded';
        }),
    },
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve(
          domain === 'people.example' && world.holder !== undefined
            ? { organization: world.holder, domain, challenge: 'c', state: 'verified' }
            : undefined,
        ),
    },
    applyJoinPolicy: ({ organization }) =>
      take(`join ${organization}`, () => {
        world.joined.push(organization);
      }),
    waysIn: {
      ofPerson: () =>
        Promise.resolve({
          accounts: Object.entries(world.accounts).map(([id, provider]) => ({ id, provider })),
          passkeys: world.passkeys,
          sessions: world.sessions,
          linkIntents: world.linkIntents,
        }),
      remove: (kind, ids) =>
        take(`remove ${kind}`, () => {
          if (kind !== 'accounts') {
            world[kind] = world[kind].filter((id) => !ids.includes(id));
            return;
          }
          const kept = Object.entries(world.accounts).filter(([id]) => !ids.includes(id));
          world.accounts = Object.fromEntries(kept);
        }),
      removeLinkIntentsOf: () =>
        take('remove link intents', () => {
          world.linkIntents = [];
        }),
    },
  };
  /** The plugin's endpoint: it deletes the sessions and writes the password. */
  const writePassword = () =>
    take('write the password', () => {
      world.sessions = [];
      world.password = 'new';
      return 'written';
    });
  return { ports, steps, writePassword, read: () => world };
}

async function reset(memory: ReturnType<typeof openMemory>, writePassword = memory.writePassword) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { resetPassword } = await import('./accounts');
  return resetPassword(memory.ports, { person: 'ada' }, writePassword);
}

const grantStates = ({ grants }: World) => grants.map(({ id, state }) => [id, state]);

/** Those of every reset: an organization of each membership and grant, the person, each session. */
const lockedFirst = [
  'lock organization:first',
  'lock organization:fourth',
  'lock organization:second',
  'lock organization:third',
  'lock person:ada',
  'lock session:session-1',
  'lock session:session-2',
];

describe('[p10] a reset of a verified account', () => {
  test('takes the organizations, the person, the sessions, the trees made from them and the counter, in this order, before its first write', async () => {
    const memory = openMemory(account(true));
    expect(await reset(memory)).toBe('written');
    expect(memory.steps.slice(0, 11)).toEqual([
      ...lockedFirst,
      'lock grant-tree:grant_root',
      'lock grant-tree:grant_self',
      'raise the counter',
      'write the person, never-verified',
    ]);
    expect(memory.steps.slice(11)).toEqual([
      'write the person, everyone',
      'revoke grant_self',
      'revoke grant_root',
      'revoke grant_child',
      'remove link intents',
      'write the password',
    ]);
  });

  test('ends its sessions and revokes the grants made from them with all below them, and no way in', async () => {
    const memory = openMemory(account(true));
    await reset(memory);
    const world = memory.read();
    expect(grantStates(world)).toEqual([
      ['grant_self', 'revoked'],
      ['grant_root', 'revoked'],
      ['grant_child', 'revoked'],
      ['grant_loose', 'active'],
      ['grant_other', 'active'],
    ]);
    expect(world).toMatchObject({
      isVerified: true,
      accounts: account(true).accounts,
      passkeys: ['passkey-1'],
      sessions: [],
      linkIntents: [],
      counter: 7,
      signInsEnded: 7,
      password: 'new',
    });
  });
});

describe('[p10] a reset of a never-verified account', () => {
  test('takes the trees of all its grants, and marks it verified by its first write', async () => {
    const memory = openMemory(account(false));
    await reset(memory);
    expect(memory.steps.slice(0, 13)).toEqual([
      ...lockedFirst,
      'lock grant-tree:grant_loose',
      'lock grant-tree:grant_root',
      'lock grant-tree:grant_self',
      'raise the counter',
      'write the person, never-verified',
      'revoke grant_self',
    ]);
    expect(memory.steps).not.toContain('write the person, everyone');
  });

  test('keeps the password it writes and loses every other way in and grant', async () => {
    const memory = openMemory(account(false));
    await reset(memory);
    const world = memory.read();
    expect(grantStates(world)).toEqual([
      ['grant_self', 'revoked'],
      ['grant_root', 'revoked'],
      ['grant_child', 'revoked'],
      ['grant_loose', 'revoked'],
      ['grant_other', 'active'],
    ]);
    expect(world).toMatchObject({
      isVerified: true,
      accounts: { 'account-1': 'credential' },
      passkeys: [],
      sessions: [],
      linkIntents: [],
      signInsEnded: 7,
      password: 'new',
    });
  });
});

describe('[p10] a reset', () => {
  test('whose password write fails rolls all of it back', async () => {
    for (const isVerified of [true, false]) {
      const memory = openMemory(account(isVerified));
      const refused = () => Promise.reject(new Error('the token is spent'));
      await rejects(reset(memory, refused), /the token is spent/u);
      expect(memory.read()).toEqual(account(isVerified));
    }
  });

  test('begins again where a grant came under a session after it held the person', async () => {
    const memory = openMemory(account(true), (step, world) => {
      if (step !== 'raise the counter' || world.grants.some(({ id }) => id === 'grant_late')) {
        return;
      }
      world.grants = [...world.grants, grantOf('late', { session: 'session-1' })];
    });
    await reset(memory);
    const { steps } = memory;
    expect(steps.filter((step) => step === 'roll back')).toHaveLength(1);
    const again = steps.slice(steps.indexOf('roll back') + 1);
    expect(again.filter((step) => step.startsWith('lock grant-tree'))).toEqual([
      'lock grant-tree:grant_late',
      'lock grant-tree:grant_root',
      'lock grant-tree:grant_self',
    ]);
    expect(grantStates(memory.read())).toContainEqual(['grant_late', 'revoked']);
  });
});

describe('[p10] a verification by the mailed link', () => {
  test('keeps the password, removes every other way in and marks the address verified', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyAddress } = await import('./accounts');
    const memory = openMemory(account(false));
    const answer = await verifyAddress(memory.ports, { person: 'ada', signInNumber: 6 }, () =>
      Promise.resolve(),
    );
    expect(answer).toEqual({ outcome: 'verified' });
    expect(memory.read()).toMatchObject({
      isVerified: true,
      accounts: { 'account-1': 'credential' },
      passkeys: [],
      sessions: [],
      password: 'old',
    });
  });

  test('is refused by name, once it holds the person, where their sign-ins ended after it began', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyAddress } = await import('./accounts');
    for (const signInNumber of [5, undefined]) {
      const memory = openMemory({ ...account(false), signInsEnded: 6 });
      const answer = await verifyAddress(memory.ports, { person: 'ada', signInNumber }, () =>
        Promise.resolve(),
      );
      expect(answer).toMatchObject({ refusal: { error: 'sign-in-ended' } });
      expect(memory.steps.at(-1)).toBe('lock person:ada');
      expect(memory.read()).toEqual({ ...account(false), signInsEnded: 6 });
    }
  });

  test('whose token is refused rolls all of it back', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyAddress } = await import('./accounts');
    const memory = openMemory(account(false));
    const refused = () => Promise.reject(new Error('invalid token'));
    await rejects(
      verifyAddress(memory.ports, { person: 'ada', signInNumber: 6 }, refused),
      /invalid token/u,
    );
    expect(memory.read()).toEqual(account(false));
  });
});

describe('[p10] a password change about to write', () => {
  test('holds the person and is refused where the sign-ins ended after it began', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { passwordChangeRefusal } = await import('./accounts');
    const memory = openMemory({ ...account(true), signInsEnded: 6 });
    expect(await passwordChangeRefusal(memory.ports, { person: 'ada', signInNumber: 6 })).toBe(
      undefined,
    );
    expect(
      await passwordChangeRefusal(memory.ports, { person: 'ada', signInNumber: 5 }),
    ).toMatchObject({ error: 'sign-in-ended' });
    expect(memory.steps).toEqual(['lock person:ada', 'lock person:ada']);
  });
});

describe('[p10] a proof of the address by the mailed token, at a domain an organization holds', () => {
  const atHolder = (isVerified: boolean): World => ({ ...account(isVerified), holder: 'fifth' });

  test('a reset of a never-verified account takes the holder in order with its organizations, and joins after the write that marks it verified', async () => {
    const memory = openMemory(atHolder(false));
    await reset(memory);
    expect(memory.steps.slice(0, 6)).toEqual([
      'lock organization:fifth',
      'lock organization:first',
      'lock organization:fourth',
      'lock organization:second',
      'lock organization:third',
      'lock person:ada',
    ]);
    const { steps } = memory;
    expect(steps.indexOf('join fifth')).toBeGreaterThan(
      steps.indexOf('write the person, never-verified'),
    );
    expect(memory.read().joined).toEqual(['fifth']);
  });

  test('a reset of a verified account takes the holder too, and joins nobody', async () => {
    const memory = openMemory(atHolder(true));
    await reset(memory);
    expect(memory.steps[0]).toBe('lock organization:fifth');
    expect(memory.read().joined).toEqual([]);
  });

  test('a verification takes the holder before the person, and joins only where its write marked the account verified', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyAddress } = await import('./accounts');
    const memory = openMemory(atHolder(false));
    const request = { person: 'ada', signInNumber: 6 };
    expect(await verifyAddress(memory.ports, request, () => Promise.resolve())).toEqual({
      outcome: 'verified',
    });
    const { steps } = memory;
    expect(steps.indexOf('lock organization:fifth')).toBeLessThan(steps.indexOf('lock person:ada'));
    expect(steps.indexOf('join fifth')).toBeGreaterThan(
      steps.indexOf('write the person, never-verified'),
    );
    expect(memory.read().joined).toEqual(['fifth']);
    const verified = openMemory(atHolder(true));
    await verifyAddress(verified.ports, request, () => Promise.resolve());
    expect(verified.read().joined).toEqual([]);
  });

  test('a refused token rolls the join back with the rest', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyAddress } = await import('./accounts');
    const memory = openMemory(atHolder(false));
    const refused = () => Promise.reject(new Error('invalid token'));
    await rejects(
      verifyAddress(memory.ports, { person: 'ada', signInNumber: 6 }, refused),
      /invalid token/u,
    );
    expect(memory.read()).toEqual(atHolder(false));
  });
});

describe('[p10] the challenge of an email sign-up', () => {
  const asked: [string, string][] = [];
  const challengeVerifier = {
    verify: (token: string, ip: string) => {
      asked.push([token, ip]);
      return Promise.resolve(
        token === 'passing'
          ? ({ outcome: 'passed' } as const)
          : ({ outcome: 'refused', reason: 'the token is spent' } as const),
      );
    },
  };

  test('lets a sign-up with a passing token go on, asking with its address', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signUpChallengeRefusal } = await import('./accounts');
    const refusal = await signUpChallengeRefusal(
      { challengeVerifier },
      { token: 'passing', ip: '192.0.2.7' },
    );
    expect(refusal).toBeUndefined();
    expect(asked.at(-1)).toEqual(['passing', '192.0.2.7']);
  });

  test('refuses one with no token by name, asking the verifier nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signUpChallengeRefusal } = await import('./accounts');
    const before = asked.length;
    for (const token of [undefined, '']) {
      expect(
        await signUpChallengeRefusal({ challengeVerifier }, { token, ip: '192.0.2.7' }),
      ).toEqual({
        error: 'challenge-required',
        error_description: 'an email sign-up needs the token of a passed challenge',
      });
    }
    expect(asked.length).toBe(before);
  });

  test('refuses one whose token the verifier refuses, by name and with its reason', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { signUpChallengeRefusal } = await import('./accounts');
    expect(
      await signUpChallengeRefusal({ challengeVerifier }, { token: 'spent', ip: '192.0.2.7' }),
    ).toEqual({ error: 'challenge-refused', error_description: 'the token is spent' });
  });
});

// Hosted qualification range fixture.
