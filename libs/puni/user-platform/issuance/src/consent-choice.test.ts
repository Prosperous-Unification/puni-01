import { describe, expect, test } from 'bun:test';
import type { PuniTarget } from '@puni-monorepo/user-platform-domain';
import type {
  PuniClientOrigin,
  PuniConsentChoice,
  PuniDcrSetting,
  PuniRolloutState,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');

const asked = {
  person: 'ada',
  session: 'session-1',
  organization: 'org-a',
  client: 'client-1',
  requestDigest: 'digest-left',
  requestedScopes: ['mcp:read', 'offline_access'],
  newAgentName: 'Left',
  asThemself: false,
  targets: ['org:org-a/mcp:notes' as PuniTarget],
  lifetimeSeconds: 3600,
};

/** In-memory ports that record, in order, each lock taken and each read and write. */
function openPorts({
  isMember = true,
  rollout = 'off',
  ssoConnection,
  origin = 'registration',
  dcr = 'allowed',
}: {
  readonly isMember?: boolean;
  readonly rollout?: PuniRolloutState;
  readonly ssoConnection?: string;
  readonly origin?: PuniClientOrigin;
  readonly dcr?: PuniDcrSetting;
} = {}) {
  const steps: string[] = [];
  const choices: PuniConsentChoice[] = [];
  let count = 0;
  const ports = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    clock: { now: () => now },
    ids: {
      unique: () => {
        count += 1;
        return String(count);
      },
    },
    sessions: {
      byId: (id: string) => {
        steps.push('read session');
        return Promise.resolve({ id, person: 'ada', expiresAt: later, ssoConnection });
      },
    },
    memberships: {
      byKey: (key: { readonly organization: string; readonly person: string }) => {
        steps.push('read membership');
        return Promise.resolve(isMember ? { ...key, role: 'member' as const } : undefined);
      },
    },
    agents: {
      byId: (id: string) => {
        steps.push('read agent');
        return Promise.resolve({
          id,
          kind: 'ai_agent' as const,
          name: 'Bob’s',
          organization: 'org-a',
          owner: 'bob',
        });
      },
    },
    rollouts: {
      stateOf: () => {
        steps.push('read rollout');
        return Promise.resolve(rollout);
      },
    },
    ssoConnections: {
      byId: (id: string) =>
        Promise.resolve({ id, organization: id === 'sso-a' ? 'org-a' : 'org-b' }),
    },
    clientOrigins: {
      originOf: () => {
        steps.push('read client origin');
        return Promise.resolve(origin);
      },
    },
    dcrSettings: {
      dcrSettingOf: () => {
        steps.push('read DCR setting');
        return Promise.resolve(dcr);
      },
    },
    namedClients: new Set<string>(),
    consentChoices: {
      add: (choice: PuniConsentChoice) => {
        steps.push('write choice');
        choices.push(choice);
        return Promise.resolve();
      },
      removePending: ({ session, requestDigest }: { session: string; requestDigest: string }) => {
        steps.push('remove pending choice');
        const index = choices.findIndex(
          (choice) => choice.session === session && choice.requestDigest === requestDigest,
        );
        if (index >= 0) choices.splice(index, 1);
        return Promise.resolve();
      },
      pendingOf: ({ session, requestDigest }: { session: string; requestDigest: string }) =>
        Promise.resolve(
          choices.find(
            (choice) =>
              choice.session === session &&
              choice.requestDigest === requestDigest &&
              choice.state === 'pending',
          ),
        ),
    },
  };
  return { ports, steps, choices };
}

describe('[p10] writing a consent choice', () => {
  test.each([
    [
      'a client a metadata document describes',
      { origin: 'metadata-document' as const, dcr: 'refused' as const },
    ],
    [
      "a session of the organization's provider under enforcement",
      { rollout: 'enforced' as const, ssoConnection: 'sso-a' },
    ],
  ])("writes 'as themself' for %s", async (_name, options) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { writeConsentChoice } = await import('./index');
    const { ports } = openPorts(options);
    const written = await writeConsentChoice(ports, {
      ...asked,
      newAgentName: undefined,
      asThemself: true,
    });
    expect(written).toMatchObject({ choice: { asThemself: true, newAgentName: undefined } });
  });

  test("takes the organization's lock and then the session's before it reads anything", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { writeConsentChoice } = await import('./index');
    const { ports, steps } = openPorts();
    const written = await writeConsentChoice(ports, asked);
    expect(written).toMatchObject({ choice: { state: 'pending', newAgentName: 'Left' } });
    expect(steps).toEqual([
      'lock organization:org-a',
      'lock session:session-1',
      'read session',
      'read membership',
      'read rollout',
      'read client origin',
      'read DCR setting',
      'remove pending choice',
      'write choice',
    ]);
  });

  test('keeps the catalogue’s scopes and, for each signed request, the latest choice alone', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { consentReferenceOf, writeConsentChoice } = await import('./index');
    const { ports, choices } = openPorts();
    await writeConsentChoice(ports, asked);
    await writeConsentChoice(ports, {
      ...asked,
      requestDigest: 'digest-right',
      newAgentName: 'Right',
    });
    const again = await writeConsentChoice(ports, { ...asked, newAgentName: 'Left again' });
    expect(choices.map(({ newAgentName }) => newAgentName)).toEqual(['Right', 'Left again']);
    expect(choices.map(({ scopes }) => scopes)).toEqual([['mcp:read'], ['mcp:read']]);
    const reference = await consentReferenceOf(ports, {
      session: 'session-1',
      requestDigest: 'digest-left',
    });
    expect(reference).toBe('choice' in again ? again.choice.id : 'no choice');
    expect(
      await consentReferenceOf(ports, { session: 'session-2', requestDigest: 'digest-left' }),
    ).toBeUndefined();
  });

  test.each([
    ['a person who is no member', { isMember: false }, {}, 'not-a-member'],
    [
      'an agent of another person',
      {},
      { agent: 'agent-bob', newAgentName: undefined },
      'agent-not-yours',
    ],
    [
      'a target of another organization',
      {},
      { targets: ['org:org-b' as PuniTarget] },
      'invalid-request',
    ],
    ['a session of another person', {}, { person: 'eve' }, 'session-required'],
    [
      'a registered client where the organization refuses DCR',
      { dcr: 'refused' as const },
      {},
      'dcr-refused',
    ],
    [
      'a password session where the organization enforces SSO',
      { rollout: 'enforced' as const },
      {},
      'sso-required',
    ],
    [
      "a session of another organization's provider where it enforces SSO",
      { rollout: 'enforced' as const, ssoConnection: 'sso-b' },
      {},
      'sso-required',
    ],
  ])('refuses %s and writes nothing', async (_name, options, changes, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { writeConsentChoice } = await import('./index');
    const { ports, choices } = openPorts(options);
    expect(await writeConsentChoice(ports, { ...asked, ...changes })).toMatchObject({
      refusal: { error },
    });
    expect(choices).toEqual([]);
  });
});

// Hosted qualification range fixture.
