import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniCleanupRequest, PuniLinkingGuardPorts } from './linking-guard';

const at = new Date('2026-12-14T06:00:00Z');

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
}

const squatted = (): World => ({
  isVerified: false,
  organizations: ['second', 'first'],
  accounts: { 'account-1': 'credential', 'account-2': 'github' },
  passkeys: ['passkey-1'],
  sessions: ['session-2', 'session-1'],
  linkIntents: ['intent-1'],
  grants: [
    grantOf('self', { kind: 'self' }),
    grantOf('root', { organization: 'third' }),
    grantOf('child', { organization: 'third', parent: 'grant_root', depth: 1, person: 'eve' }),
    grantOf('leaf', { organization: 'third', parent: 'grant_child', depth: 2 }),
    grantOf('other', { person: 'eve' }),
  ],
  counter: 6,
  signInsEnded: 0,
});

/**
 * Ports over memory for the account of Ada, in which a run that rejects is undone. `onStep` is told
 * of each step before it is taken, and may change the world as another transaction would.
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
  const ports: PuniLinkingGuardPorts = {
    transactionRunner: {
      async run(work) {
        const before = structuredClone(world);
        try {
          return await work(undefined);
        } catch (cause) {
          steps.push('roll back');
          // What another transaction did meanwhile stays.
          const { organizations, isVerified } = world;
          const sessions = [...new Set([...before.sessions, ...world.sessions])];
          world = { ...before, organizations, isVerified, sessions };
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
        take('write the person', () => {
          if (among === 'never-verified' && world.isVerified) return 'unmatched';
          world.signInsEnded = signInNumber;
          if (marksVerified) world.isVerified = true;
          return 'recorded';
        }),
    },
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
  return { ports, steps, read: () => world };
}

const nothingKept = { person: 'ada', keeps: 'nothing', marksVerified: false } as const;

async function clean(ports: PuniLinkingGuardPorts, request: PuniCleanupRequest = nothingKept) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { cleanNeverVerified } = await import('./linking-guard');
  return cleanNeverVerified(ports, request);
}

async function judge(
  ports: PuniLinkingGuardPorts,
  { provider = 'google', signInNumber }: { provider?: string; signInNumber: number | undefined },
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { linkingGuardHook } = await import('./linking-guard');
  return linkingGuardHook(ports)({ person: 'ada', provider, signInNumber });
}

const locks = [
  'lock organization:first',
  'lock organization:second',
  'lock organization:third',
  'lock person:ada',
  'lock session:session-1',
  'lock session:session-2',
  'lock grant-tree:grant_root',
  'lock grant-tree:grant_self',
  'raise the counter',
];

describe('[p10] the cleanup of an account nobody has verified', () => {
  test("takes an organization its caller goes on to write in, by id with the person's own", async () => {
    const { ports, steps } = openMemory({ ...squatted(), organizations: ['second'], grants: [] });
    const request = {
      ...nothingKept,
      marksVerified: true,
      alsoLocks: { organizations: ['first'] },
    };
    expect(await clean(ports, request)).toEqual({ outcome: 'cleaned', signInNumber: 7 });
    expect(steps.slice(0, 6)).toEqual([
      'lock organization:first',
      'lock organization:second',
      'lock person:ada',
      'lock session:session-1',
      'lock session:session-2',
      'raise the counter',
    ]);
  });

  test('takes every lock in their order, the counter last, before its first write', async () => {
    const { ports, steps } = openMemory(squatted());
    expect(await clean(ports)).toEqual({ outcome: 'cleaned', signInNumber: 7 });
    expect(steps.slice(0, locks.length + 1)).toEqual([...locks, 'write the person']);
    // With the intents first it would wait for a link that has spent one, and then miss its account.
    expect(steps.slice(-4)).toEqual([
      'remove passkeys',
      'remove accounts',
      'remove sessions',
      'remove link intents',
    ]);
  });

  test('tells each organization whose connection an account removed was of, after every lock and before the intents', async () => {
    const accounts = {
      'account-1': 'credential',
      'account-2': 'sso-second',
      'account-3': 'github',
    };
    const { ports, steps } = openMemory({ ...squatted(), accounts });
    await clean(ports);
    expect(steps.slice(0, locks.length)).toEqual(locks);
    expect(steps.slice(-3)).toEqual([
      'remove sessions',
      'queue linked-state-changed org:second/members',
      'remove link intents',
    ]);
  });

  test("removes every way in and revokes the person's grants with all below them, and no other", async () => {
    const { ports, read } = openMemory(squatted());
    await clean(ports);
    const { grants, isVerified, ...rest } = read();
    expect(rest).toEqual({
      organizations: ['second', 'first'],
      accounts: {},
      passkeys: [],
      sessions: [],
      linkIntents: [],
      counter: 7,
      signInsEnded: 7,
    });
    expect(isVerified).toBe(false);
    expect(grants.map(({ id, state, version }) => [id, state, version])).toEqual([
      ['grant_self', 'revoked', 2],
      ['grant_root', 'revoked', 2],
      ['grant_child', 'revoked', 2],
      ['grant_leaf', 'revoked', 2],
      ['grant_other', 'active', 1],
    ]);
  });

  test('keeps the password and marks the address verified where it is told to', async () => {
    const { ports, read } = openMemory(squatted());
    await clean(ports, { person: 'ada', keeps: 'password', marksVerified: true });
    expect(read()).toMatchObject({
      isVerified: true,
      accounts: { 'account-1': 'credential' },
      passkeys: [],
      sessions: [],
    });

    const empty = { accounts: {}, passkeys: [], sessions: [], linkIntents: [], grants: [] };
    const bare = openMemory({ ...squatted(), ...empty });
    await clean(bare.ports, { person: 'ada', keeps: 'nothing', marksVerified: true });
    expect(bare.read().isVerified).toBe(true);
  });

  test('begins again where an organization came to it before it held the person', async () => {
    const { ports, steps, read } = openMemory(squatted(), (step, world) => {
      if (step === 'lock organization:first' && !world.organizations.includes('fourth')) {
        world.organizations = [...world.organizations, 'fourth'];
      }
    });
    expect(await clean(ports)).toEqual({ outcome: 'cleaned', signInNumber: 7 });
    expect(steps.filter((step) => step === 'roll back')).toHaveLength(1);
    const again = steps.slice(steps.indexOf('roll back') + 1);
    expect(again.slice(0, 4)).toEqual([
      'lock organization:first',
      'lock organization:fourth',
      'lock organization:second',
      'lock organization:third',
    ]);
    expect(read().accounts).toEqual({});
  });

  test('removes a session that was written after it had read them, and holds its lock first', async () => {
    const { ports, steps, read } = openMemory(squatted(), (step, world) => {
      if (step !== 'raise the counter' || world.sessions.includes('session-3')) return;
      world.sessions = [...world.sessions, 'session-3'];
    });
    await clean(ports);
    expect(read().sessions).toEqual([]);
    expect(steps.slice(0, steps.indexOf('roll back'))).not.toContain('remove sessions');
    const again = steps.slice(steps.indexOf('roll back') + 1);
    expect(again.filter((step) => step.includes('session'))).toEqual([
      'lock session:session-1',
      'lock session:session-2',
      'lock session:session-3',
      'remove sessions',
    ]);
  });

  test.each(['lock organization:first', 'raise the counter'])(
    'removes nothing where the address is verified by %p',
    async (moment) => {
      const { ports, read } = openMemory(squatted(), (step, world) => {
        if (step === moment) world.isVerified = true;
      });
      expect(await clean(ports)).toEqual({ outcome: 'already-verified' });
      expect(read()).toEqual({ ...squatted(), isVerified: true });
    },
  );

  test('fails whole where a grant was changed in spite of its lock', async () => {
    const { ports, read } = openMemory(squatted(), (step, world) => {
      if (step !== 'revoke grant_child') return;
      world.grants = world.grants.map((grant) =>
        grant.id === 'grant_child' ? { ...grant, version: 2 } : grant,
      );
    });
    await rejects(clean(ports), /grant_child was changed/u);
    expect(read()).toEqual(squatted());
  });
});

describe('[p10] a social sign-in about to join an account', () => {
  test('goes on with the number of its own cleanup, or with the one it finds where nothing is left', async () => {
    const { ports, steps, read } = openMemory(squatted());
    expect(await judge(ports, { signInNumber: 6 })).toEqual({ signInNumber: 7 });
    steps.length = 0;
    expect(await judge(ports, { provider: 'github', signInNumber: 6 })).toEqual({
      signInNumber: 7,
    });
    expect(steps).not.toContain('raise the counter');
    expect(read().signInsEnded).toBe(7);
  });

  test('joins a verified account, which loses nothing, unless it began before its sign-ins ended', async () => {
    const verified = { ...squatted(), isVerified: true, signInsEnded: 5 };
    const { ports, steps, read } = openMemory(verified);
    expect(await judge(ports, { signInNumber: 5 })).toEqual({ signInNumber: 5 });
    expect(steps).toEqual(['lock person:ada']);
    for (const signInNumber of [4, undefined]) {
      expect(await judge(ports, { signInNumber })).toMatchObject({
        refusal: { error: 'sign-in-ended' },
      });
    }
    expect(read()).toEqual(verified);
  });

  test('is judged as of a verified account where the address is verified before the cleanup', async () => {
    const { ports, read } = openMemory(squatted(), (step, world) => {
      if (step === 'raise the counter') world.isVerified = true;
    });
    expect(await judge(ports, { signInNumber: 6 })).toEqual({ signInNumber: 6 });
    expect(read()).toEqual({ ...squatted(), isVerified: true });
  });

  test('by Microsoft, whose verified-email claim better-auth reads, joins and cleans as Google does', async () => {
    const { ports, read } = openMemory(squatted());
    expect(await judge(ports, { provider: 'microsoft', signInNumber: 6 })).toEqual({
      signInNumber: 7,
    });
    expect(read()).toMatchObject({ accounts: {}, sessions: [], signInsEnded: 7 });
  });

  test('by a provider whose word on addresses has no rule joins and cleans nothing', async () => {
    for (const isVerified of [true, false]) {
      const { ports, steps } = openMemory({ ...squatted(), isVerified });
      expect(await judge(ports, { provider: 'apple', signInNumber: 6 })).toMatchObject({
        refusal: { error: 'social-account-not-linked' },
      });
      expect(steps).toEqual([]);
    }
  });
});
