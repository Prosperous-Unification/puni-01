import { describe, expect, test } from 'bun:test';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import type { PuniScimUser } from './index';

const personOf = (id: string): PuniPerson => ({
  id,
  name: id,
  email: `${id}@people.example`,
  emailVerified: true,
});
/** Accounts with an address at the domain of `first`, of whom only Ada is its member. */
const people = [personOf('ada'), personOf('bob')];
const holders: Readonly<Record<string, string>> = {
  'people.example': 'first',
  'other.example': 'second',
};

/** Ports over memory, with the steps taken. */
function openMemory() {
  const steps: string[] = [];
  const ports = {
    domainClaims: {
      verifiedClaimOf: (domain: string) => {
        const organization = holders[domain];
        return Promise.resolve(
          organization === undefined
            ? undefined
            : ({ organization, domain, challenge: 'challenge-1', state: 'verified' } as const),
        );
      },
    },
    memberships: {
      byKey: ({ organization, person }: { organization: string; person: string }) =>
        Promise.resolve(
          organization === 'first' && person === 'ada'
            ? ({ organization, person, role: 'member' } as const)
            : undefined,
        ),
    },
    people: {
      byEmail: (email: string) => {
        steps.push(`read ${email}`);
        return Promise.resolve(people.find((person) => person.email === email.toLowerCase()));
      },
    },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
  };
  return { ports, steps };
}

const userOf = (email: string, more: Partial<PuniScimUser> = {}): PuniScimUser => ({
  organization: 'first',
  userName: email,
  primaryEmail: email,
  emails: [email],
  ...more,
});

async function resolve(user: PuniScimUser) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { resolveScimUser } = await import('./scim-resolver');
  return resolveScimUser(openMemory().ports, user);
}

describe('[p10] the SCIM resolver', () => {
  test('creates a person whose address nobody has, at a verified domain of the organization', async () => {
    expect(await resolve(userOf('new@People.example'))).toEqual({ outcome: 'create' });
  });

  test('links an account that is there only where its person is a member', async () => {
    expect(await resolve(userOf('ada@people.example'))).toEqual({ outcome: 'link', person: 'ada' });
    expect(await resolve(userOf('bob@people.example'))).toMatchObject({
      outcome: 'refused',
      error: 'scim-account-not-member',
    });
  });

  const own = userOf('new@people.example');
  test.each([
    ['nobody holds', userOf('eve@elsewhere.example')],
    ['another organization holds', userOf('eve@other.example')],
    ['is below a verified one', userOf('eve@sub.people.example')],
    ['only the user name is outside of', { ...own, userName: 'eve@elsewhere.example' }],
    ['a user name that is no address lacks', { ...own, userName: 'eve' }],
    ['only the address is outside of', { ...own, primaryEmail: 'eve@other.example' }],
    ['one more address is outside of', { ...own, emails: [...own.emails, 'eve@mail.example'] }],
    ['a member has no more', userOf('ada@people.example', { organization: 'second' })],
  ])('refuses a user at a domain that %s', async (_name, user) => {
    expect(await resolve(user)).toMatchObject({
      outcome: 'refused',
      error: 'scim-email-outside-domains',
    });
  });

  test('judges a creation again under the lock of its address', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { takenAddressRefusal } = await import('./scim-resolver');
    const { ports, steps } = openMemory();
    expect(await takenAddressRefusal(ports, 'New@People.example')).toBeUndefined();
    expect(await takenAddressRefusal(ports, 'Bob@People.example')).toMatchObject({
      error: 'email-address-taken',
    });
    expect(steps).toEqual([
      'lock email:new@people.example',
      'read new@people.example',
      'lock email:bob@people.example',
      'read bob@people.example',
    ]);
  });
});

describe('[p10] a directory that moves a person to another address', () => {
  async function loadRefusal() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { scimAddressChangeRefusal } = await import('./index');
    return scimAddressChangeRefusal;
  }

  test('keeps them verified within its verified domains, holding the address before the organization', async () => {
    const scimAddressChangeRefusal = await loadRefusal();
    const { ports, steps } = openMemory();
    const moved = { organization: 'first', email: 'ada.new@people.example' };
    expect(await scimAddressChangeRefusal(ports, moved)).toBeUndefined();
    expect(steps).toEqual([
      'lock email:ada.new@people.example',
      'read ada.new@people.example',
      'lock organization:first',
    ]);
  });

  test('is refused by name at a domain of another organization or of none, and at a taken address', async () => {
    const scimAddressChangeRefusal = await loadRefusal();
    const { ports } = openMemory();
    for (const email of ['ada@other.example', 'ada@elsewhere.example']) {
      const refusal = await scimAddressChangeRefusal(ports, { organization: 'first', email });
      expect([email, refusal?.error]).toEqual([email, 'scim-email-outside-domains']);
      expect(refusal?.error_description).toContain('verified domain');
    }
    const taken = { organization: 'first', email: 'bob@people.example' };
    expect((await scimAddressChangeRefusal(ports, taken))?.error).toBe('email-address-taken');
  });
});
