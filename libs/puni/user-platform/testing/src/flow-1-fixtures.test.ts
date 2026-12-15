import { describe, expect, onTestFinished, test } from 'bun:test';

/** The fixtures in a store of SQLite, which the integration test reads back on both dialects. */
async function openFixtures() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { addFlow1Fixtures, openTestStore } = await import('./index');
  const store = await openTestStore('sqlite');
  onTestFinished(() => store.close());
  return { store, fixtures: await addFlow1Fixtures(store), addFlow1Fixtures };
}

describe('[p10] the fixtures of flow 1', () => {
  test('are verified people, each a member of the organization at their domain', async () => {
    const { store, fixtures } = await openFixtures();
    for (const { organization, domain, owner, admin, member } of [
      fixtures.automatic,
      fixtures.inviteOnly,
    ]) {
      expect(await store.organizations.byId(organization.id)).toEqual(organization);
      const members = [
        ['owner', owner],
        ['admin', admin],
        ['member', member],
      ] as const;
      for (const [role, person] of members) {
        const found = await store.people.byEmail(`${role}@${domain}`);
        expect(found).toEqual(person);
        expect(found?.emailVerified).toBe(true);
        const key = { organization: organization.id, person: person.id };
        expect(await store.memberships.ofPerson(person.id)).toEqual([{ ...key, role }]);
      }
      expect(await store.memberships.ofOrganization(organization.id)).toHaveLength(3);
    }
  });

  test('are members who joined by the membership path, each join in the activity log', async () => {
    const { store, fixtures } = await openFixtures();
    for (const { organization, owner, admin, member } of [
      fixtures.automatic,
      fixtures.inviteOnly,
    ]) {
      const logged = (await store.organizations.activityOf(organization.id)).filter(
        ({ action }) => action === 'member.join',
      );
      const members = [
        ['owner', owner],
        ['admin', admin],
        ['member', member],
      ] as const;
      expect(
        logged.map(({ actor, action, target, summary }) => [actor, action, target, summary]),
      ).toEqual(
        members.map(([role, { id }]) => [
          { kind: 'system' },
          'member.join',
          `member:${id}`,
          `joined as ${role}`,
        ]),
      );
    }
  });

  test('are a verified domain of each organization, with its join policy', async () => {
    const { store, fixtures } = await openFixtures();
    for (const { organization, domain, joinPolicy } of [fixtures.automatic, fixtures.inviteOnly]) {
      const claim = await store.domainClaims.verifiedClaimOf(domain);
      expect(claim).toMatchObject({ organization: organization.id, domain, state: 'verified' });
      const key = { organization: organization.id, domain };
      expect(await store.joinPolicies.byKey(key)).toEqual(joinPolicy);
    }
    expect(fixtures.automatic.joinPolicy).toMatchObject({
      mode: 'automatic',
      defaultRole: 'member',
    });
    expect(fixtures.inviteOnly.joinPolicy.mode).toBe('invite-only');
  });

  test('are join policies their owner set by the path of its route, each in the activity log', async () => {
    const { store, fixtures } = await openFixtures();
    for (const { organization, domain, owner, joinPolicy } of [
      fixtures.automatic,
      fixtures.inviteOnly,
    ]) {
      const logged = (await store.organizations.activityOf(organization.id)).filter(
        ({ action }) => action === 'join-policy.set',
      );
      expect(logged.map(({ actor, target }) => [actor, target])).toEqual([
        [{ kind: 'person', id: owner.id }, `domain:${domain}`],
      ]);
      expect(logged[0]?.summary).toContain(joinPolicy.mode);
    }
  });

  test('are domains their owner proved by the TXT record at the challenge name, against a test resolver', async () => {
    const { store, fixtures } = await openFixtures();
    for (const { organization, domain, owner } of [fixtures.automatic, fixtures.inviteOnly]) {
      const claim = await store.domainClaims.verifiedClaimOf(domain);
      expect(fixtures.txtRecords.get(`_puni-challenge.${domain}`)).toEqual([
        String(claim?.challenge),
      ]);
      const logged = await store.organizations.activityOf(organization.id);
      expect(
        logged
          .filter(({ action }) => action.startsWith('domain.'))
          .map(({ actor, action, target }) => [actor, action, target]),
      ).toEqual([
        [{ kind: 'person', id: owner.id }, 'domain.claim', `domain:${domain}`],
        [{ kind: 'person', id: owner.id }, 'domain.verify', `domain:${domain}`],
      ]);
    }
  });

  test('are a verified person of no organization, at a domain nobody claims', async () => {
    const { store, fixtures } = await openFixtures();
    const { outsider } = fixtures;
    expect(await store.people.byId(outsider.id)).toEqual({ ...outsider, emailVerified: true });
    expect(await store.memberships.ofPerson(outsider.id)).toEqual([]);
    const domain = outsider.email.split('@')[1] ?? '';
    expect(await store.domainClaims.verifiedClaimOf(domain)).toBeUndefined();
  });

  test('are others at each call, so that one store holds several', async () => {
    const { store, fixtures, addFlow1Fixtures } = await openFixtures();
    const more = await addFlow1Fixtures(store);
    expect(more.automatic.domain).not.toBe(fixtures.automatic.domain);
    expect(await store.domainClaims.verifiedClaims()).toHaveLength(4);
  });
});

test('[p10] the fixtures of flow 1 are people auth signs up and verifies, where the store is its', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { addFlow1Fixtures, openTestStore } = await import('./index');
  const store = await openTestStore('sqlite');
  onTestFinished(() => store.close());
  const signedUp: string[] = [];
  const fixtures = await addFlow1Fixtures({
    ...store,
    signUpVerified: async ({ name, email }) => {
      signedUp.push(email);
      const person = { id: `person-${String(signedUp.length)}`, name, email, emailVerified: true };
      await store.people.add(person);
      return person;
    },
  });
  const { automatic, inviteOnly, outsider } = fixtures;
  expect(signedUp).toEqual(
    [automatic, inviteOnly]
      .flatMap(({ owner, admin, member }) => [owner, admin, member])
      .concat(outsider)
      .map(({ email }) => email),
  );
  expect(await store.memberships.ofOrganization(automatic.organization.id)).toContainEqual({
    organization: automatic.organization.id,
    person: automatic.admin.id,
    role: 'admin',
  });
});
