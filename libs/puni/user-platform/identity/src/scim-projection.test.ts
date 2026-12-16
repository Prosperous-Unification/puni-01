import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniScimProjectionPorts } from './index';

const later = new Date('2026-12-16T10:00:00Z');
const by = { kind: 'scim-connection', id: 'directory-1' } as const;

function grantOf(id: PuniGrant['id'], more: Partial<PuniGrant> = {}): PuniGrant {
  return {
    id,
    kind: 'delegation',
    organization: 'first',
    person: 'ada',
    scopes: [],
    targets: [],
    audience: 'https://mcp.example',
    depth: 0,
    asThemself: false,
    version: 1,
    expiresAt: later,
    idleUntil: later,
    state: 'active',
    ...more,
  };
}

/** The verified domain of the organization `first`. */
const verified = 'first.example';

/**
 * Ports over memory; `steps` has each lock and write in the order they came, and `members` the
 * people of `first` who are members.
 */
function openMemory(grants: PuniGrant[], members: string[] = ['ada']) {
  const steps: string[] = [];
  let counter = 4;
  const step = <Answer>(name: string, answer: Answer): Promise<Answer> => {
    steps.push(name);
    return Promise.resolve(answer);
  };
  const ports: PuniScimProjectionPorts = {
    transactionRunner: { run: (work) => work(undefined) },
    locks: { lock: (key) => step(`lock ${key}`, undefined) },
    grants: {
      activeOfPerson: (person) =>
        Promise.resolve(
          grants.filter((grant) => grant.person === person && grant.state === 'active'),
        ),
      activeChildrenOf: (parents) =>
        Promise.resolve(
          grants.filter(
            ({ parent, state }) =>
              parent !== undefined && parents.includes(parent) && state === 'active',
          ),
        ),
      ancestorsOf: (id) => {
        const parent = grants.find((grant) => grant.id === id)?.parent;
        return Promise.resolve(grants.filter((grant) => grant.id === parent));
      },
      replace: (grant) => {
        grants.splice(
          grants.findIndex(({ id }) => id === grant.id),
          1,
          grant,
        );
        return step(`revoke ${grant.id}`, 'replaced' as const);
      },
    },
    signInCounter: {
      raise: () => step('raise sign-ins', (counter += 1)),
      recordEnd: ({ signInNumber }) =>
        step(`record end ${String(signInNumber)}`, 'recorded' as const),
    },
    waysIn: {
      ofPerson: () =>
        Promise.resolve({
          accounts: [],
          passkeys: [],
          sessions: ['session-2', 'session-1'],
          linkIntents: [],
        }),
      remove: (kind, ids) => step(`remove ${kind} ${ids.join(' ')}`, undefined),
      removeLinkIntentsOf: () => Promise.resolve(),
    },
    memberships: {
      byKey: ({ organization, person }) =>
        Promise.resolve(
          organization === 'first' && members.includes(person)
            ? { organization, person, role: 'member' as const }
            : undefined,
        ),
    },
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve(
          domain === verified
            ? { organization: 'first', domain, challenge: 'c', state: 'verified' as const }
            : undefined,
        ),
    },
    applyDirectoryRole: ({ role }) => step(`membership ${String(role)}`, undefined),
  };
  return { ports, steps, grants };
}

async function loadProjection() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { projectScimPerson } = await import('./index');
  return projectScimPerson;
}

const person = {
  organization: 'first',
  person: 'ada',
  addresses: [`ada@${verified}`],
  by,
} as const;

describe('[p10] the projection of a person a directory holds', () => {
  test('gives an active one the role of their groups through the membership path', async () => {
    const projectScimPerson = await loadProjection();
    const { ports, steps } = openMemory([]);
    await projectScimPerson(ports, { ...person, active: true, roles: ['admin'] });
    await projectScimPerson(ports, { ...person, active: true, roles: [] });
    expect(steps).toEqual([
      'lock organization:first',
      'membership admin',
      'lock organization:first',
      'membership member',
    ]);
  });

  test('makes one who is no member a member only where every address is at a verified domain', async () => {
    const projectScimPerson = await loadProjection();
    const { ports, steps } = openMemory([], []);
    const active = { ...person, active: true, roles: [] };
    const outside = [`ada@${verified}`, 'ada@elsewhere.example'];
    expect(await projectScimPerson(ports, { ...active, addresses: outside })).toMatchObject({
      outcome: 'refused',
      error: 'scim-email-outside-domains',
    });
    expect(steps).toEqual(['lock organization:first']);
    expect(await projectScimPerson(ports, active)).toBeUndefined();
    expect(steps).toEqual([
      'lock organization:first',
      'lock organization:first',
      'membership member',
    ]);
  });

  test('leaves a member at a domain the organization verifies no more to the membership path', async () => {
    const projectScimPerson = await loadProjection();
    const { ports, steps } = openMemory([]);
    const addresses = ['ada@elsewhere.example'];
    expect(
      await projectScimPerson(ports, { ...person, addresses, active: true, roles: [] }),
    ).toBeUndefined();
    expect(steps).toEqual(['lock organization:first', 'membership member']);
  });

  test('deprovisions one no longer active: locks in order, ends the sign-ins, then removes the member', async () => {
    const projectScimPerson = await loadProjection();
    const grants = [
      grantOf('grant_b'),
      grantOf('grant_c', { parent: 'grant_b', depth: 1, person: 'agent-owner' }),
      grantOf('grant_a', { kind: 'self', session: 'session-1' }),
      grantOf('grant_z', { organization: 'second' }),
    ];
    const { ports, steps } = openMemory(grants);
    await projectScimPerson(ports, { ...person, active: false, roles: [] });
    expect(steps).toEqual([
      'lock organization:first',
      'lock person:ada',
      'lock session:session-1',
      'lock session:session-2',
      'lock grant-tree:grant_a',
      'lock grant-tree:grant_b',
      'lock grant-tree:grant_z',
      'raise sign-ins',
      'record end 5',
      'revoke grant_b',
      'revoke grant_a',
      'revoke grant_c',
      'remove sessions session-2 session-1',
      'membership undefined',
    ]);
    const states = Object.fromEntries(grants.map(({ id, state }) => [id, state]));
    expect(states).toEqual({
      grant_a: 'revoked',
      grant_b: 'revoked',
      grant_c: 'revoked',
      grant_z: 'active',
    });
  });
});
