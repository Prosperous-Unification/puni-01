import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type {
  PuniActivity,
  PuniDomainClaim,
  PuniEmailMessage,
  PuniRollout,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

function createPorts(claims: PuniDomainClaim[], failing: ReadonlySet<string> = new Set()) {
  const failures: string[] = [];
  const unmarked: string[] = [];
  const replace = (claim: PuniDomainClaim) => {
    claims.splice(
      claims.findIndex(
        (one) => one.organization === claim.organization && one.domain === claim.domain,
      ),
      1,
      claim,
    );
    return Promise.resolve();
  };
  return {
    failures,
    unmarked,
    clock: { now: () => now },
    ids: { unique: () => 'id' },
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: { lock: () => Promise.resolve() },
    dnsResolver: {
      txt: (name: string) => {
        if ([...failing].some((domain) => name.endsWith(domain))) {
          return Promise.reject(new Error('SERVFAIL'));
        }
        const found = claims.find(
          ({ domain }) => name === `_puni-challenge.${domain}` && domain.startsWith('kept'),
        );
        return Promise.resolve(
          found
            ? { outcome: 'found' as const, records: [found.challenge] }
            : { outcome: 'missing' as const },
        );
      },
    },
    memberships: { byKey: () => Promise.resolve(undefined) },
    organizations: { addActivity: () => Promise.resolve() },
    domainClaims: {
      add: () => Promise.resolve(),
      byKey: ({ organization, domain }: { organization: string; domain: string }) =>
        Promise.resolve(
          claims.find((one) => one.organization === organization && one.domain === domain),
        ),
      verifiedClaimOf: () => Promise.resolve(undefined),
      verifiedClaims: () => Promise.resolve(claims.filter(({ state }) => state === 'verified')),
      replace,
    },
    ssoConnections: {
      idsOfOrganization: () => Promise.resolve([]),
      lock: () => Promise.resolve(),
      markDomainVerifiedAt: () => Promise.resolve(),
      markDomainUnverifiedAt: ({ domain }: { domain: string }) => {
        unmarked.push(domain);
        return Promise.resolve();
      },
    },
    logFailure: (what: string) => {
      failures.push(what);
    },
  };
}

const claimOf = (domain: string, missingSince?: Date): PuniDomainClaim => ({
  organization: 'first',
  domain,
  challenge: `puni-domain-verification=${domain}`,
  state: 'verified',
  missingSince,
});

test('[p10] the daily job lapses a record missing for 7 days, starts the clock of one just missed, and keeps one found', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { checkVerifiedDomains } = await import('./index');
  const claims = [
    claimOf('kept.example', daysAgo(2)),
    claimOf('gone.example', daysAgo(7)),
    claimOf('new.example'),
  ];
  const ports = createPorts(claims);
  expect(await checkVerifiedDomains(ports)).toEqual({
    found: 1,
    missing: 1,
    lapsed: 1,
    changed: 0,
  });
  expect(claims.map(({ domain, state, missingSince }) => [domain, state, missingSince])).toEqual([
    ['kept.example', 'verified', undefined],
    ['gone.example', 'lapsed', undefined],
    ['new.example', 'verified', now],
  ]);
  expect(ports.unmarked).toEqual(['gone.example']);
});

test('[p10] a lookup that fails starts no clock: the others are checked and the job fails naming it', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { checkVerifiedDomains } = await import('./index');
  const claims = [claimOf('broken.example', daysAgo(8)), claimOf('gone.example', daysAgo(8))];
  const ports = createPorts(claims, new Set(['broken.example']));
  await rejects(checkVerifiedDomains(ports), {
    message:
      'the daily check could not check the verified domains broken.example; the others were checked',
  });
  expect(claims.map(({ state }) => state)).toEqual(['verified', 'lapsed']);
  expect(ports.failures).toEqual(['the verified domain broken.example cannot be checked']);
});

function createReminderPorts(rollouts: PuniRollout[], failingTo: ReadonlySet<string> = new Set()) {
  const steps: string[] = [];
  const log: PuniActivity[] = [];
  const sent: PuniEmailMessage[] = [];
  const failures: string[] = [];
  const identities: Readonly<Record<string, readonly string[]>> = {
    ada: ['credential', 'connection-1'],
    bob: ['credential'],
    eve: [],
  };
  return {
    steps,
    log,
    sent,
    failures,
    ports: {
      transactionRunner: {
        run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined),
      },
      locks: {
        lock: (key: string) => {
          steps.push(`lock ${key}`);
          return Promise.resolve();
        },
      },
      clock: { now: () => now },
      rolloutSettings: {
        byOrganization: (organization: string) => {
          steps.push('read rollout');
          return Promise.resolve(rollouts.find((one) => one.organization === organization));
        },
        listWithGraceDates: () => Promise.resolve(rollouts),
      },
      memberships: {
        ofOrganization: (organization: string) =>
          Promise.resolve(
            ['ada', 'bob', 'eve'].map((person) => ({
              organization,
              person,
              role: 'member' as const,
            })),
          ),
      },
      people: {
        byId: (id: string) =>
          Promise.resolve({ id, name: id, email: `${id}@people.example`, emailVerified: true }),
      },
      linkedMethods: {
        ofPerson: (person: string) =>
          Promise.resolve(
            (identities[person] ?? []).map((provider) => ({
              id: provider,
              provider,
              subject: 's',
            })),
          ),
      },
      ssoConnections: { idsOfOrganization: () => Promise.resolve(['connection-1']) },
      organizations: {
        byId: (id: string) => Promise.resolve({ id, name: 'First', slug: 'first' }),
        addActivity: (activity: PuniActivity) => {
          log.push(activity);
          return Promise.resolve();
        },
        hasActivity: ({
          organization,
          action,
          target,
        }: Omit<PuniActivity, 'actor' | 'summary' | 'at'>) =>
          Promise.resolve(
            log.some(
              (row) =>
                row.organization === organization && row.action === action && row.target === target,
            ),
          ),
      },
      emailSender: {
        send: (message: PuniEmailMessage) => {
          if (failingTo.has(message.to))
            return Promise.reject(new Error('the mail server refused it'));
          sent.push(message);
          return Promise.resolve();
        },
      },
      signInAddress: 'https://auth.example.test',
      logFailure: (what: string) => {
        failures.push(what);
      },
    },
  };
}

const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);

test('[p10] the daily job reminds the members without a linked identity once for each day before the grace date, under the lock of the organization', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { sendGraceReminders } = await import('./index');
  const rollout: PuniRollout = { organization: 'first', state: 'available', graceDate: inDays(3) };
  const { ports, steps, log, sent } = createReminderPorts([rollout]);
  expect(await sendGraceReminders(ports)).toBe(2);
  expect(sent.map(({ to }) => to)).toEqual(['bob@people.example', 'eve@people.example']);
  expect(steps.slice(0, 2)).toEqual(['lock organization:first', 'read rollout']);
  expect(log).toMatchObject([
    {
      actor: { kind: 'system' },
      action: 'rollout.grace-reminder',
      target: `grace-date:${inDays(3).toISOString()}:3`,
    },
  ]);
  expect(await sendGraceReminders(ports)).toBe(0);
  expect(sent).toHaveLength(2);
});

test('[p10] the daily job reminds nobody while SSO is off, before the first reminder day or past the grace date', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { sendGraceReminders } = await import('./index');
  for (const rollout of [
    { organization: 'first', state: 'off', graceDate: inDays(3) },
    { organization: 'first', state: 'available', graceDate: inDays(30) },
    { organization: 'first', state: 'available', graceDate: inDays(-2) },
  ] as const) {
    const { ports, log, sent } = createReminderPorts([rollout]);
    expect(await sendGraceReminders(ports)).toBe(0);
    expect([log, sent]).toEqual([[], []]);
  }
});

test('[p10] a reminder whose mail fails is logged, the other organizations are still tried, and the job fails naming each that failed', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { sendGraceReminders } = await import('./index');
  const rollouts: PuniRollout[] = [
    { organization: 'first', state: 'available', graceDate: inDays(1) },
    { organization: 'second', state: 'available', graceDate: inDays(1) },
  ];
  const { ports, sent, failures } = createReminderPorts(rollouts, new Set(['bob@people.example']));
  await rejects(sendGraceReminders(ports), {
    message:
      'the daily job could not remind the unlinked members of the organizations first, second; the others were reminded',
  });
  expect(sent).toEqual([]);
  expect(failures).toEqual([
    'the grace reminder of the organization first failed',
    'the grace reminder of the organization second failed',
  ]);
});

test("[p10] the daily job prunes the feed's events from before the day it keeps", async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { pruneFeedEvents } = await import('./index');
  const pruned: Date[] = [];
  const eventFeed = {
    prune: (before: Date) => {
      pruned.push(before);
      return Promise.resolve();
    },
  };
  await pruneFeedEvents({ clock: { now: () => now }, eventFeed });
  expect(pruned).toEqual([daysAgo(1)]);
});
