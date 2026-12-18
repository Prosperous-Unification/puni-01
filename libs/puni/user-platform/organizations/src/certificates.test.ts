import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniEmailMessage,
  PuniIdpCertificate,
} from '@puni-monorepo/user-platform-ports';

const notAfter = new Date('2027-01-01T00:00:00Z');
/** Reads each certificate that is not `unreadable`, as auth's reader of X.509 does. */
const certificateReader = {
  factsOf: (encoded: string) =>
    encoded === 'unreadable' ? undefined : { fingerprint: `sha-of-${encoded}`, notAfter },
};

describe('[p10] the signing certificates of a SAML provider', () => {
  test('are each read as their fingerprint and the end of their validity', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readCertificates } = await import('./index');
    expect(readCertificates({ certificateReader }, ['first', 'second'])).toEqual({
      value: [
        { fingerprint: 'sha-of-first', notAfter },
        { fingerprint: 'sha-of-second', notAfter },
      ],
    });
  });

  test('are refused by their place where one is no certificate', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readCertificates } = await import('./index');
    expect(readCertificates({ certificateReader }, ['first', 'unreadable'])).toEqual({
      problem: 'signing certificate 2 is no X.509 certificate',
    });
  });
});

const now = new Date('2026-12-16T12:00:00Z');
const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000 - 3_600_000);

/**
 * Two organizations, `first` with an owner, an admin and a member and the connections `one` and
 * `two`, `second` with the connection `three`, and an orphan certificate of a deleted connection.
 */
function createWarningPorts(certificates: PuniIdpCertificate[], failing = new Set<string>()) {
  const steps: string[] = [];
  const log: PuniActivity[] = [];
  const sent: PuniEmailMessage[] = [];
  const failures: string[] = [];
  const connections: Readonly<Record<string, string>> = {
    one: 'first',
    two: 'first',
    three: 'second',
  };
  const members: Readonly<Record<string, readonly [string, PuniOrganizationRole][]>> = {
    first: [
      ['olive', 'owner'],
      ['adam', 'admin'],
      ['mia', 'member'],
    ],
    second: [['sam', 'owner']],
  };
  const ports = {
    transactionRunner: {
      run: async <T>(work: (transaction: unknown) => Promise<T>) => {
        steps.push('begin');
        const done = await work(undefined);
        steps.push('commit');
        return done;
      },
    },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    clock: { now: () => now },
    idpCertificates: {
      endingBy: (by: Date) =>
        Promise.resolve(certificates.filter((each) => each.notAfter.getTime() <= by.getTime())),
      ofConnection: (connection: string) => {
        steps.push(`read ${connection}`);
        return Promise.resolve(certificates.filter((each) => each.connection === connection));
      },
    },
    ssoConnections: {
      byId: (id: string) => {
        const organization = connections[id];
        return Promise.resolve(organization === undefined ? undefined : { id, organization });
      },
      idsOfOrganization: (organization: string) =>
        Promise.resolve(Object.keys(connections).filter((id) => connections[id] === organization)),
    },
    memberships: {
      ofOrganization: (organization: string) =>
        Promise.resolve(
          (members[organization] ?? []).map(([person, role]) => ({ organization, person, role })),
        ),
    },
    people: {
      byId: (id: string) =>
        Promise.resolve({ id, name: id, email: `${id}@a.example`, emailVerified: true }),
    },
    organizations: {
      byId: (id: string) => Promise.resolve({ id, name: `Org ${id}`, slug: id }),
      hasActivity: ({
        organization,
        action,
        target,
      }: Omit<PuniActivity, 'actor' | 'summary' | 'at'>) => {
        steps.push(`look ${target}`);
        return Promise.resolve(
          log.some(
            (row) =>
              row.organization === organization && row.action === action && row.target === target,
          ),
        );
      },
      addActivity: (activity: PuniActivity) => {
        if (failing.has(activity.organization)) return Promise.reject(new Error('refused'));
        steps.push(`write ${activity.target}`);
        log.push(activity);
        return Promise.resolve();
      },
    },
    emailSender: {
      send: (message: PuniEmailMessage) => {
        steps.push(`send ${message.to}`);
        sent.push(message);
        return Promise.resolve();
      },
    },
    logFailure: (what: string) => {
      failures.push(what);
    },
  };
  return { steps, log, sent, failures, ports };
}

describe('[p10] the daily warnings of ending signing certificates', () => {
  test("warn each organization's owners and admins once at each of 30, 14, 7 and 1 days, not at 45 or after the end", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { warnExpiringCertificates } = await import('./index');
    const certificates = [
      { connection: 'one', fingerprint: 'a30', notAfter: inDays(30) },
      { connection: 'one', fingerprint: 'a45', notAfter: inDays(45) },
      { connection: 'two', fingerprint: 'b10', notAfter: inDays(10) },
      { connection: 'two', fingerprint: 'b-ended', notAfter: inDays(-2) },
      { connection: 'three', fingerprint: 'c1', notAfter: inDays(1) },
      { connection: 'deleted', fingerprint: 'd7', notAfter: inDays(7) },
    ];
    const { log, sent, ports } = createWarningPorts(certificates);
    expect(await warnExpiringCertificates(ports)).toBe(3);
    expect(log.map(({ organization, target, actor }) => [organization, target, actor])).toEqual([
      ['first', 'certificate:one:a30:30', { kind: 'system' }],
      ['first', 'certificate:two:b10:14', { kind: 'system' }],
      ['second', 'certificate:three:c1:1', { kind: 'system' }],
    ]);
    expect(sent.map(({ to }) => to)).toEqual([
      'olive@a.example',
      'olive@a.example',
      'adam@a.example',
      'adam@a.example',
      'sam@a.example',
    ]);
    expect(sent[0]?.text).toContain('a30');
    expect(await warnExpiringCertificates(ports)).toBe(0);
    expect(log).toHaveLength(3);
    expect(sent).toHaveLength(5);
  });

  test('take organization:<id> before reading the certificates and their rows, and send only after the commit', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { warnExpiringCertificates } = await import('./index');
    const { steps, ports } = createWarningPorts([
      { connection: 'three', fingerprint: 'c7', notAfter: inDays(7) },
    ]);
    await warnExpiringCertificates(ports);
    expect(steps).toEqual([
      'begin',
      'lock organization:second',
      'read three',
      'look certificate:three:c7:7',
      'write certificate:three:c7:7',
      'commit',
      'send sam@a.example',
    ]);
  });

  test('an organization that fails is logged, the others are warned, and the job then fails naming it', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { warnExpiringCertificates } = await import('./index');
    const { log, sent, failures, ports } = createWarningPorts(
      [
        { connection: 'one', fingerprint: 'a7', notAfter: inDays(7) },
        { connection: 'three', fingerprint: 'c7', notAfter: inDays(7) },
      ],
      new Set(['first']),
    );
    await rejects(warnExpiringCertificates(ports), {
      message:
        'the daily job could not warn of the ending signing certificates of the organizations first; the others were warned',
    });
    expect(log.map(({ organization }) => organization)).toEqual(['second']);
    expect(sent.map(({ to }) => to)).toEqual(['sam@a.example']);
    expect(failures).toEqual(['the certificate warnings of the organization first failed']);
  });
});

describe('[p10] the certificate status of a connection', () => {
  const statusPorts = (
    role: PuniOrganizationRole | undefined,
    certificates: PuniIdpCertificate[],
  ) => ({
    clock: { now: () => now },
    memberships: {
      byKey: ({ organization, person }: { organization: string; person: string }) =>
        Promise.resolve(role && { organization, person, role }),
    },
    ssoConnections: { idsOfOrganization: () => Promise.resolve(['one']) },
    idpCertificates: { ofConnection: () => Promise.resolve(certificates) },
  });
  const asked = { organization: 'first', person: 'adam', connection: 'one' };

  test('shows an owner or admin each certificate, and the connection failing once one has ended', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { connectionCertificatesShownTo } = await import('./index');
    const ended = { connection: 'one', fingerprint: 'old', notAfter: inDays(-1) };
    const current = { connection: 'one', fingerprint: 'new', notAfter: inDays(200) };
    const ending = { connection: 'one', fingerprint: 'soon', notAfter: inDays(20) };
    expect(
      await connectionCertificatesShownTo(statusPorts('admin', [ended, current]), asked),
    ).toEqual({
      certificates: {
        connection: 'one',
        status: 'failing',
        certificates: [
          { fingerprint: 'old', notAfter: ended.notAfter, status: 'expired' },
          { fingerprint: 'new', notAfter: current.notAfter, status: 'valid' },
        ],
      },
    });
    const answer = await connectionCertificatesShownTo(statusPorts('owner', [ending]), asked);
    expect(answer).toMatchObject({ certificates: { status: 'expiring' } });
    expect(await connectionCertificatesShownTo(statusPorts('owner', []), asked)).toMatchObject({
      certificates: { status: 'healthy', certificates: [] },
    });
  });

  test("refuses a member, and names a connection that is not the organization's", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { connectionCertificatesShownTo } = await import('./index');
    expect(await connectionCertificatesShownTo(statusPorts('member', []), asked)).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
    const elsewhere = { ...asked, connection: 'three' };
    expect(await connectionCertificatesShownTo(statusPorts('owner', []), elsewhere)).toMatchObject({
      refusal: { error: 'sso-connection-not-found' },
    });
  });
});
