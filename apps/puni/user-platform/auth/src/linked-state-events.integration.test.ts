import { randomUUID } from 'node:crypto';
import { expect, setDefaultTimeout, test } from 'bun:test';
import type { PuniEventFeed } from '@puni-monorepo/user-platform-ports';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

/** The cursor of the feed's newest event. */
async function lastCursorOf(eventFeed: PuniEventFeed) {
  const read = await eventFeed.allEvents({ cursor: 0 });
  if (read.outcome !== 'events') throw new Error('the feed answered resume-too-old');
  return read.events.at(-1)?.cursor ?? 0;
}

/** The linked-state events after `cursor`, as topic and person. */
async function linkedStatesAfter(eventFeed: PuniEventFeed, cursor: number) {
  const read = await eventFeed.allEvents({ cursor });
  if (read.outcome !== 'events') throw new Error('the feed answered resume-too-old');
  return read.events
    .filter(({ kind }) => kind === 'linked-state-changed')
    .map(({ topic, payload }) => ({ topic, payload }));
}

/** Auth with flow 1's rows and the test's own provider, its admin signed in. */
async function openSsoManagement(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSsoFlow } = await import('./sso-flow.test-host');
  const flow = await openSsoFlow(dialect);
  const { automatic } = flow.fixtures;
  const adminBrowser = await flow.auth.signInWithPassword(automatic.admin);
  const { adapter } = await flow.auth.auth.$context;
  const pathOf = (connection: string) =>
    `/organizations/${automatic.organization.id}/sso-connections/${connection}`;
  const connection = await flow.registerOwn(
    adminBrowser,
    automatic.organization.id,
    automatic.domain,
  );
  const times = { createdAt: new Date(), updatedAt: new Date() };
  /** Links an identity of the connection to `person`, as a sign-in through it does. */
  const addLink = (person: string) =>
    adapter.create({
      model: 'account',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { providerId: connection, accountId: randomUUID(), userId: person, ...times },
    });
  return {
    ...flow,
    ...automatic,
    connection,
    addLink,
    change: (body: Readonly<Record<string, unknown>>) =>
      adminBrowser.ask('PATCH', pathOf(connection), body),
    remove: () => adminBrowser.ask('DELETE', pathOf(connection)),
  };
}

describeOnEachDialect(
  'the linked-state events of a change that removes linked identities',
  (dialect) => {
    setDefaultTimeout(startTimeoutMs);

    test('[p10] an identity change of a connection tells its organization of each member it unlinked, and of nobody else', async () => {
      const flow = await openSsoManagement(dialect);
      const { eventFeed } = flow.auth;
      await flow.addLink(flow.member.id);
      const stranger = randomUUID();
      await flow.auth.store.people.add({
        id: stranger,
        name: 'Zed',
        email: 'zed@elsewhere.example',
        emailVerified: true,
      });
      await flow.addLink(stranger);
      const from = await lastCursorOf(eventFeed);

      const kept = await flow.change({ clientSecret: `secret-${randomUUID()}` });
      expect(kept.status).toBe(200);
      expect(await linkedStatesAfter(eventFeed, from)).toEqual([]);

      const moved = await flow.change({ discoveryUrl: flow.provider.otherDiscoveryUrl });
      expect(moved.status).toBe(200);
      expect(await linkedStatesAfter(eventFeed, from)).toEqual([
        {
          topic: `org:${flow.organization.id}/members`,
          payload: { person: flow.member.id },
        },
      ]);
    });

    test('[p10] the deletion of a connection tells its organization of each member who had an identity of it', async () => {
      const flow = await openSsoManagement(dialect);
      const { eventFeed } = flow.auth;
      await flow.addLink(flow.member.id);
      const from = await lastCursorOf(eventFeed);

      expect((await flow.remove()).status).toBe(204);
      expect(await linkedStatesAfter(eventFeed, from)).toEqual([
        {
          topic: `org:${flow.organization.id}/members`,
          payload: { person: flow.member.id },
        },
      ]);
    });

    test('[p10] a reset that cleans a never-verified account tells each organization whose connection an identity it removed was of', async () => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { openTestAuth } = await import('./auth.test-host');
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { newPassword, openAccountsFlow } = await import('./accounts-flow.test-host');
      const auth = await openTestAuth({ dialect, more: socialClients });
      const linking = await openLinkingFlow(auth, dialect);
      const accounts = openAccountsFlow(auth);
      const { store } = auth;
      const { adapter } = await auth.auth.$context;
      const email = 'ada@people.example';
      const { person } = await linking.signUp(email);
      for (const id of ['linked', 'other']) {
        await store.organizations.add({ id, name: id, slug: id });
        await adapter.create({
          model: 'ssoProvider',
          // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
          data: {
            providerId: `sso-${id}`,
            organizationId: id,
            domain: `${id}.example`,
            issuer: `https://${id}.example`,
            userId: person.id,
          },
        });
        await auth.join({ organization: id, person: person.id, role: 'member' });
      }
      await linking.addAccount(person.id, 'sso-linked', 'ada-linked');
      const from = await lastCursorOf(auth.eventFeed);

      const reset = await accounts.reset(await accounts.requestReset(email), newPassword());
      expect(reset.status).toBe(200);
      expect(await linking.readAccounts()).toEqual(['credential']);
      expect(await linkedStatesAfter(auth.eventFeed, from)).toEqual([
        { topic: 'org:linked/members', payload: { person: person.id } },
      ]);
    });
  },
);
