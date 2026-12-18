import { describe, expect, test } from 'bun:test';
import type {
  PuniActivity,
  PuniDomainClaim,
  PuniMembership,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const domain = 'acme.example';
const recordName = `_puni-challenge.${domain}`;

/** In-memory ports that write down each lock, write and transaction in the order they come. */
function createPorts({
  memberships = [
    { organization: 'first', person: 'ada', role: 'admin' },
    { organization: 'second', person: 'bob', role: 'owner' },
  ],
  connections = { first: ['c-2', 'c-1'], second: ['c-3'] },
}: {
  readonly memberships?: readonly PuniMembership[];
  readonly connections?: Readonly<Record<string, readonly string[]>>;
} = {}) {
  const happened: string[] = [];
  const claims = new Map<string, PuniDomainClaim>();
  const txt = new Map<string, readonly string[]>();
  const activity: PuniActivity[] = [];
  const connectionsOf = new Map(Object.entries(connections));
  const keyOf = ({ organization, domain: name }: { organization: string; domain: string }) =>
    `${organization}/${name}`;
  let next = 0;
  const ports = {
    happened,
    claims,
    txt,
    activity,
    connectionsOf,
    clock: { now: () => now },
    ids: { unique: () => `id-${String((next += 1))}` },
    transactionRunner: {
      run: async <T>(work: (transaction: unknown) => Promise<T>): Promise<T> => {
        happened.push('begin');
        const answer = await work(undefined);
        happened.push('commit');
        return answer;
      },
    },
    locks: {
      lock: (key: string) => {
        happened.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    dnsResolver: {
      txt: (name: string) => {
        happened.push(`dns ${name}`);
        const records = txt.get(name);
        return Promise.resolve(
          records === undefined
            ? { outcome: 'missing' as const }
            : { outcome: 'found' as const, records },
        );
      },
    },
    memberships: {
      byKey: ({ organization, person }: { organization: string; person: string }) =>
        Promise.resolve(
          memberships.find((one) => one.organization === organization && one.person === person),
        ),
    },
    organizations: {
      addActivity: (row: PuniActivity) => {
        activity.push(row);
        return Promise.resolve();
      },
    },
    domainClaims: {
      add: (claim: PuniDomainClaim) => {
        happened.push(`add ${keyOf(claim)}`);
        claims.set(keyOf(claim), claim);
        return Promise.resolve();
      },
      byKey: (key: { organization: string; domain: string }) =>
        Promise.resolve(claims.get(keyOf(key))),
      verifiedClaimOf: (name: string) =>
        Promise.resolve(
          [...claims.values()].find((claim) => claim.domain === name && claim.state === 'verified'),
        ),
      verifiedClaims: () =>
        Promise.resolve([...claims.values()].filter(({ state }) => state === 'verified')),
      replace: (claim: PuniDomainClaim) => {
        happened.push(`replace ${keyOf(claim)} ${claim.state}`);
        claims.set(keyOf(claim), claim);
        return Promise.resolve();
      },
    },
    ssoConnections: {
      idsOfOrganization: (organization: string) =>
        Promise.resolve([...(connectionsOf.get(organization) ?? [])].sort()),
      lock: (id: string) => {
        happened.push(`lock connection ${id}`);
        return Promise.resolve();
      },
      markDomainVerifiedAt: (key: { organization: string; domain: string }) => {
        happened.push(`mark verified ${keyOf(key)}`);
        return Promise.resolve();
      },
      markDomainUnverifiedAt: (key: { organization: string; domain: string }) => {
        happened.push(`mark unverified ${keyOf(key)}`);
        return Promise.resolve();
      },
    },
    logFailure: (what: string) => {
      happened.push(`failure ${what}`);
    },
  };
  return ports;
}

type Ports = ReturnType<typeof createPorts>;

function addClaim(ports: Ports, claim: Partial<PuniDomainClaim> & { organization: string }) {
  const stored: PuniDomainClaim = {
    domain,
    challenge: `puni-domain-verification=${claim.organization}`,
    state: 'pending',
    ...claim,
  };
  ports.claims.set(`${stored.organization}/${stored.domain}`, stored);
  return stored;
}

const ada = { organization: 'first', domain, person: 'ada' };
const bob = { organization: 'second', domain, person: 'bob' };

describe('[p10] a domain claim and its DNS proof', () => {
  test('a claim is pending, with a challenge of one TXT string at a name of its own', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { claimDomain } = await import('./index');
    const ports = createPorts();
    const answer = await claimDomain(ports, ada);
    expect(answer).toEqual({
      claim: {
        domain,
        state: 'pending',
        challenge: 'puni-domain-verification=id-1',
        recordName,
        missingSince: undefined,
      },
    });
    expect(await claimDomain(ports, ada)).toEqual(answer);
    expect(ports.happened.slice(0, 4)).toEqual([
      'begin',
      'lock organization:first',
      `lock domain:${domain}`,
      `add first/${domain}`,
    ]);
    const member = { organization: 'first', domain, person: 'eve' };
    expect(
      await claimDomain(createPorts({ memberships: [{ ...member, role: 'member' }] }), member),
    ).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
  });

  test('a proof asks DNS outside the transaction, then locks each connection, the organization and the domain', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDomain } = await import('./index');
    const ports = createPorts();
    const claim = addClaim(ports, { organization: 'first' });
    ports.txt.set(recordName, ['v=spf1 -all', claim.challenge]);
    expect(await verifyDomain(ports, ada)).toMatchObject({ claim: { state: 'verified' } });
    expect(ports.happened).toEqual([
      `dns ${recordName}`,
      'begin',
      'lock connection c-1',
      'lock connection c-2',
      'lock organization:first',
      `lock domain:${domain}`,
      `replace first/${domain} verified`,
      `mark verified first/${domain}`,
      'commit',
    ]);
    expect(ports.activity.map(({ action }) => action)).toEqual(['domain.verify']);
  });

  test('a token is found beside a TXT record of exactly 255 bytes, which the adapter joins to it', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDomain } = await import('./index');
    const ports = createPorts();
    const claim = addClaim(ports, { organization: 'first' });
    ports.txt.set(recordName, [`${'x'.repeat(255)}${claim.challenge}`]);
    expect(await verifyDomain(ports, ada)).toMatchObject({ claim: { state: 'verified' } });
  });

  test('no record, no claim or no role proves nothing, and nothing is written', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDomain } = await import('./index');
    const ports = createPorts();
    expect(await verifyDomain(ports, ada)).toMatchObject({
      refusal: { error: 'domain-not-claimed' },
    });
    addClaim(ports, { organization: 'first' });
    ports.txt.set(recordName, ['puni-domain-verification=another']);
    const missing = await verifyDomain(ports, ada);
    expect(missing).toMatchObject({ refusal: { error: 'challenge-not-found' } });
    expect(JSON.stringify(missing)).toContain(recordName);
    const stranger = { ...ada, person: 'mallory' };
    expect(await verifyDomain(ports, stranger)).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
    expect(ports.happened.filter((step) => !step.startsWith('dns'))).toEqual([]);
  });

  test("a second organization's proof is refused, and the holder's record is checked in a transaction of its own", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDomain } = await import('./index');
    const ports = createPorts();
    addClaim(ports, { organization: 'first', state: 'verified' });
    const claim = addClaim(ports, { organization: 'second' });
    ports.txt.set(recordName, [claim.challenge]);
    expect(await verifyDomain(ports, bob)).toMatchObject({ refusal: { error: 'domain-held' } });
    expect(ports.happened).toEqual([
      `dns ${recordName}`,
      'begin',
      'lock connection c-3',
      'lock organization:second',
      `lock domain:${domain}`,
      'commit',
      `dns ${recordName}`,
      'begin',
      'lock connection c-1',
      'lock connection c-2',
      'lock organization:first',
      `lock domain:${domain}`,
      `replace first/${domain} verified`,
      'commit',
    ]);
    // The holder's record is missing, so its lapse clock starts at once.
    expect(ports.claims.get(`first/${domain}`)?.missingSince).toEqual(now);
    expect(ports.claims.get(`second/${domain}`)?.state).toBe('pending');
  });

  test('a claim changed since DNS was asked begins the proof again; a connection added begins the locks again', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDomain } = await import('./index');
    const ports = createPorts();
    const claim = addClaim(ports, {
      organization: 'first',
      state: 'verified',
      missingSince: daysAgo(8),
    });
    ports.txt.set(recordName, [claim.challenge]);
    const { lock } = ports.locks;
    let changes = 0;
    ports.locks.lock = async (key: string) => {
      await lock(key);
      if (key !== `domain:${domain}` || changes > 0) return;
      changes += 1;
      ports.claims.set(`first/${domain}`, { ...claim, state: 'lapsed', missingSince: undefined });
      ports.connectionsOf.set('first', ['c-1', 'c-2', 'c-9']);
    };
    expect(await verifyDomain(ports, ada)).toMatchObject({ claim: { state: 'verified' } });
    // Once for the connection added, once for the claim changed, and once more to write.
    expect(ports.happened.filter((step) => step === 'begin')).toHaveLength(3);
    expect(ports.happened).toContain('lock connection c-9');
    expect(ports.claims.get(`first/${domain}`)).toMatchObject({
      state: 'verified',
      missingSince: undefined,
    });
  });
});

describe('[p10] the re-check of a verified domain', () => {
  test('it takes the same locks in the same order, starts the clock, and lapses after 7 days', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckDomain } = await import('./index');
    const ports = createPorts();
    const fresh = addClaim(ports, { organization: 'first', state: 'verified' });
    expect(await recheckDomain(ports, fresh)).toBe('missing');
    expect(ports.happened).toEqual([
      `dns ${recordName}`,
      'begin',
      'lock connection c-1',
      'lock connection c-2',
      'lock organization:first',
      `lock domain:${domain}`,
      `replace first/${domain} verified`,
      'commit',
    ]);
    const old = addClaim(ports, {
      organization: 'first',
      state: 'verified',
      missingSince: daysAgo(7),
    });
    expect(await recheckDomain(ports, old)).toBe('lapsed');
    expect(ports.happened.slice(-3)).toEqual([
      `replace first/${domain} lapsed`,
      `mark unverified first/${domain}`,
      'commit',
    ]);
    expect(ports.activity.map(({ action, actor }) => [action, actor])).toEqual([
      ['domain.lapse', { kind: 'system' }],
    ]);
  });

  test('a found record clears the clock; a claim changed since DNS was asked is left as it is', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckDomain } = await import('./index');
    const ports = createPorts();
    const claim = addClaim(ports, {
      organization: 'first',
      state: 'verified',
      missingSince: daysAgo(3),
    });
    ports.txt.set(recordName, [claim.challenge]);
    expect(await recheckDomain(ports, claim)).toBe('found');
    expect(ports.claims.get(`first/${domain}`)?.missingSince).toBeUndefined();
    ports.txt.clear();
    const stale = { ...claim, missingSince: daysAgo(9) };
    expect(await recheckDomain(ports, stale)).toBe('changed');
    expect(ports.claims.get(`first/${domain}`)).toMatchObject({
      state: 'verified',
      missingSince: undefined,
    });
  });
});
