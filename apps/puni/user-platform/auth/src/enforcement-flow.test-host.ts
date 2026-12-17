import { randomUUID } from 'node:crypto';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import type { PuniTestBrowser } from './auth.test-host';
import { createMeeting, holdAt } from './membership-flow.test-host';
import { openPasskeyFlow } from './passkey-flow.test-host';
import { openRolloutFlow } from './rollout-flow.test-host';

/**
 * The rollout's flow of `dialect` with SSO available, and what enforcement's proof asks of it: the
 * owner's passkey, its routes, the recovery's mail, grants written as fixtures and the meetings of
 * two requests at once.
 */
export async function openEnforcementFlow(dialect: 'sqlite' | 'postgres') {
  const flow = await openRolloutFlow(dialect);
  const { auth, automatic, connections, organization, readAnswer } = flow;
  const passkeys = openPasskeyFlow(auth);
  const { adapter } = await auth.auth.$context;
  const of = `/organizations/${organization}`;
  const bySso = await flow.openSso();
  const ownerKey = await passkeys.createAuthenticator();
  const byOwner = await auth.signInWithPassword(automatic.owner);

  /** The ids of the passkeys of `person`. */
  const passkeysOf = async (person: PuniPerson) =>
    (await auth.rolloutPorts.waysIn.ofPerson(person.id)).passkeys;
  const select = async (browser: PuniTestBrowser) =>
    readAnswer(await browser.ask('POST', `${of}/selection`));

  return {
    ...flow,
    passkeys,
    bySso,
    ownerKey,
    byOwner,
    passkeysOf,
    select,
    /** Adds the owner's passkey in their password session, as before enforcement anyone may. */
    enrolOwner: async () => {
      const answer = await passkeys.register(byOwner, ownerKey);
      if (!answer.ok) throw new Error(`no passkey: ${await answer.text()}`);
      return (await passkeysOf(automatic.owner))[0] ?? '';
    },
    turnOn: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('POST', `${of}/enforcement`)),
    turnOff: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('DELETE', `${of}/enforcement`)),
    deletePasskey: async (browser: PuniTestBrowser, passkey: string) =>
      readAnswer(await browser.ask('DELETE', `/passkeys/${passkey}`)),
    changeRole: async (browser: PuniTestBrowser, person: PuniPerson, role: string) =>
      readAnswer(await browser.ask('PATCH', `${of}/members/${person.id}`, { role })),
    removeMember: async (browser: PuniTestBrowser, person: PuniPerson) =>
      readAnswer(await browser.ask('DELETE', `${of}/members/${person.id}`)),
    changeSecret: async (browser: PuniTestBrowser) =>
      readAnswer(
        await browser.ask('PATCH', `${of}/sso-connections/${connections.automatic}`, {
          clientSecret: randomUUID(),
        }),
      ),
    deleteConnection: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('DELETE', `${of}/sso-connections/${connections.automatic}`)),
    /** Renames the person of `browser`'s session by better-auth's own route. */
    rename: async (browser: PuniTestBrowser, name: string) =>
      readAnswer(await browser.send('POST', '/update-user', { name })),
    setSessionPolicy: async (browser: PuniTestBrowser) =>
      readAnswer(
        await browser.ask('PUT', `${of}/session-policy`, {
          lifetimeSeconds: 3600,
          idleTimeoutSeconds: 600,
        }),
      ),
    readLinkPrompts: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('GET', '/link-prompts')),
    /** Makes `person` a member by a fixture write, as a join or an invitation would. */
    addMember: (person: PuniPerson) =>
      auth.transactionRunner.run(() =>
        auth.membershipPorts.memberships.add({ organization, person: person.id, role: 'member' }),
      ),
    invite: async (browser: PuniTestBrowser) => {
      const email = `invited-${randomUUID().slice(0, 8)}@people.example`;
      const body = { email, role: 'member', organizationId: organization };
      return readAnswer(await browser.send('POST', '/organization/invite-member', body));
    },
    /** Has the connection's domain count as verified, or not. */
    markConnection: (domainVerified: boolean) =>
      adapter.updateMany({
        model: 'ssoProvider',
        where: [{ field: 'providerId', value: connections.automatic }],
        update: { domainVerified },
      }),
    /** Makes `person` an owner by a fixture write, as a change by another owner would. */
    makeOwner: (person: PuniPerson) =>
      auth.transactionRunner.run(() =>
        auth.membershipPorts.memberships.replace({
          organization,
          person: person.id,
          role: 'owner',
        }),
      ),
    /** Begins a recovery with the owner's passkey in a new browser, and answers the route. */
    startRecovery: async (browser = auth.openBrowser()) => {
      const asked = await browser.send('GET', '/passkey/generate-authenticate-options');
      const options = (await asked.json()) as { readonly challenge: string };
      const response = await ownerKey.authenticate(options);
      const answer = await readAnswer(await browser.ask('POST', `${of}/recovery`, { response }));
      return { browser, answer };
    },
    confirmRecovery: async (browser: PuniTestBrowser, token: string) =>
      readAnswer(await browser.ask('POST', `${of}/recovery/confirmation`, { token })),
    readRecoveryToken: async () => (await auth.readMail(automatic.owner.email)).token,
    /** Has every recovery have ended an hour ago. */
    endRecoveries: () =>
      adapter.updateMany({
        model: 'recovery',
        where: [{ field: 'organization', value: organization }],
        update: { endsAt: new Date(Date.now() - 3_600_000) },
      }),
    readRecoveries: () => auth.readRaw('recovery', 'owner'),
    readState: async () =>
      (await auth.rolloutPorts.rolloutSettings.byOrganization(organization))?.state,
    /** A delegation made from the session of `browser`, as consent writes one. */
    addDelegation: async (browser: PuniTestBrowser, person: PuniPerson) => {
      const id = `grant_${randomUUID()}` as const;
      const soon = new Date(Date.now() + 3_600_000);
      await auth.store.grants.add({
        id,
        kind: 'delegation',
        organization,
        person: person.id,
        session: await flow.sessionOf(browser),
        scopes: ['mcp:read'],
        targets: [],
        audience: 'https://mcp.example',
        depth: 0,
        authorizedBy: 'consent',
        asThemself: false,
        version: 1,
        expiresAt: soon,
        idleUntil: soon,
        state: 'active',
      });
      return id;
    },
    readGrant: async (id: PuniGrant['id']) => auth.store.grants.byId(id),
    readSelfGrants: async (person: PuniPerson) =>
      (await auth.store.grants.activeOfPerson(person.id)).filter(({ kind }) => kind === 'self'),
    /**
     * Has turning enforcement on meet the other request of a race at `method` of `other`: turning on
     * comes there at its first read after its lock, the rollout's row (`start`), at its write of that
     * row once it has read all it decides by (`decided`), or at its read of the grants it revokes
     * (`revoking`). Met where both have read and neither has written, the two see each other only
     * through a guard.
     */
    meetTurningOn: <Other extends object>(
      at: 'start' | 'decided' | 'revoking',
      other: Other,
      method: keyof Other & string,
    ) => {
      const meeting = createMeeting(2);
      const { rolloutSettings, grants } = auth.rolloutPorts;
      if (at === 'start') holdAt(meeting, rolloutSettings, 'byOrganization');
      else if (at === 'decided') holdAt(meeting, rolloutSettings, 'save');
      else holdAt(meeting, grants, 'activeOfOrganization');
      holdAt(meeting, other, method);
    },
  };
}
