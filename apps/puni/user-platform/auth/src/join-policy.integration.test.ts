import { randomUUID } from 'node:crypto';
import { expect, onTestFinished, setDefaultTimeout, spyOn, test } from 'bun:test';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { PuniTestBrowser } from './auth.test-host';

/** The first SSO case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

type Rule =
  | { readonly mode: 'invite-only' | 'request-to-join' }
  | { readonly mode: 'automatic'; readonly defaultRole: 'member' | 'admin' };

interface RequestBody {
  readonly id: string;
  readonly person: string;
  readonly state: 'open' | 'approved' | 'refused';
}

async function askOf(browser: PuniTestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.ask(method, path, body && { ...body });
  const text = await answer.text();
  return { status: answer.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
}

/** Auth with Flow 1's fixtures, social providers, and the routes of join policies and requests. */
async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openMembershipFlow } = await import('./membership-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { newPassword, openAccountsFlow } = await import('./accounts-flow.test-host');
  const auth = await openTestAuth({ dialect, more: socialClients });
  const flow = await openMembershipFlow(auth);
  const linking = await openLinkingFlow(auth, dialect);
  return {
    auth,
    flow,
    linking,
    newPassword,
    ...openAccountsFlow(auth),
    ...flow.fixtures,
    setPolicy: (browser: PuniTestBrowser, organization: string, domain: string, rule: Rule) =>
      askOf(browser, 'PUT', `/organizations/${organization}/domains/${domain}/join-policy`, rule),
    requestToJoin: (browser: PuniTestBrowser, organization: string) =>
      askOf(browser, 'POST', `/organizations/${organization}/join-requests`),
    listRequests: (browser: PuniTestBrowser, organization: string) =>
      askOf(browser, 'GET', `/organizations/${organization}/join-requests`),
    decide: (
      browser: PuniTestBrowser,
      organization: string,
      request: string,
      decision: 'approval' | 'refusal',
    ) =>
      askOf(browser, 'POST', `/organizations/${organization}/join-requests/${request}/${decision}`),
    roleOf: async (person: PuniPerson, organization: string) =>
      (await auth.store.memberships.byKey({ organization, person: person.id }))?.role,
    /** A new verified account at `domain`, signed up and verified by the mailed link. */
    signUpAt: (domain: string, name = 'newcomer') =>
      auth.signUpVerified({ name, email: `${name}-${randomUUID().slice(0, 8)}@${domain}` }),
  };
}

const requestOf = ({ body }: { readonly body: unknown }) => body as RequestBody;

describeOnEachDialect('join policies of verified domains', (dialect) => {
  test('[p10] an email account verified at a domain with automatic join joins with the default role; one at an invite-only domain joins nobody', async () => {
    const join = await openFlow(dialect);
    const { automatic, inviteOnly } = join;
    const byAdmin = await join.auth.signInWithPassword(automatic.admin);
    const set = await join.setPolicy(byAdmin, automatic.organization.id, automatic.domain, {
      mode: 'automatic',
      defaultRole: 'admin',
    });
    expect(set).toEqual({
      status: 200,
      body: { domain: automatic.domain, mode: 'automatic', defaultRole: 'admin' },
    });
    const joined = await join.signUpAt(automatic.domain);
    expect(await join.roleOf(joined, automatic.organization.id)).toBe('admin');
    const activity = await join.flow.readActivity(automatic.organization.id);
    expect(activity.at(-1)).toMatchObject({
      actor: { kind: 'system' },
      action: 'member.join',
      target: `member:${joined.id}`,
    });

    const outsider = await join.signUpAt(inviteOnly.domain);
    expect(await join.roleOf(outsider, inviteOnly.organization.id)).toBe(undefined);
    expect(await join.auth.store.memberships.ofPerson(outsider.id)).toEqual([]);
    const byOutsider = await join.auth.signInWithPassword(outsider);
    const refused = await join.requestToJoin(byOutsider, inviteOnly.organization.id);
    expect(refused).toMatchObject({ status: 403, body: { error: 'join-request-not-allowed' } });
  });

  test("[p10] a request to join waits for an admin's approval through auth's route, and a refusal adds nobody", async () => {
    const join = await openFlow(dialect);
    const { inviteOnly } = join;
    const organization = inviteOnly.organization.id;
    const byAdmin = await join.auth.signInWithPassword(inviteOnly.admin);
    const rule = { mode: 'request-to-join' } as const;
    expect((await join.setPolicy(byAdmin, organization, inviteOnly.domain, rule)).status).toBe(200);
    const byMember = await join.auth.signInWithPassword(inviteOnly.member);
    const notPermitted = await join.setPolicy(byMember, organization, inviteOnly.domain, rule);
    expect(notPermitted).toMatchObject({ status: 403, body: { error: 'not-permitted' } });

    const asking = await join.signUpAt(inviteOnly.domain);
    expect(await join.roleOf(asking, organization)).toBe(undefined);
    const byAsking = await join.auth.signInWithPassword(asking);
    const asked = await join.requestToJoin(byAsking, organization);
    expect(asked).toMatchObject({ status: 200, body: { person: asking.id, state: 'open' } });
    const { id } = requestOf(asked);
    expect(await join.listRequests(byAdmin, organization)).toMatchObject({
      status: 200,
      body: [{ id, person: asking.id, state: 'open' }],
    });
    expect((await join.listRequests(byMember, organization)).status).toBe(403);
    expect((await join.decide(byMember, organization, id, 'approval')).status).toBe(403);
    expect(await join.roleOf(asking, organization)).toBe(undefined);
    const approved = await join.decide(byAdmin, organization, id, 'approval');
    expect(approved).toMatchObject({ status: 200, body: { id, state: 'approved' } });
    expect(await join.roleOf(asking, organization)).toBe('member');
    const again = await join.decide(byAdmin, organization, id, 'refusal');
    expect(again).toMatchObject({ status: 409, body: { error: 'join-request-decided' } });

    const refusedOne = await join.signUpAt(inviteOnly.domain, 'refused');
    const byRefused = await join.auth.signInWithPassword(refusedOne);
    const second = requestOf(await join.requestToJoin(byRefused, organization));
    const refusal = await join.decide(byAdmin, organization, second.id, 'refusal');
    expect(refusal).toMatchObject({ status: 200, body: { state: 'refused' } });
    expect(await join.roleOf(refusedOne, organization)).toBe(undefined);
    expect(await join.listRequests(byAdmin, organization)).toMatchObject({ body: [] });
  });

  test('[p10] a social account at a domain with automatic join joins; one at an invite-only domain, or with an unverified address, joins nobody', async () => {
    const join = await openFlow(dialect);
    const { automatic, inviteOnly } = join;
    const address = `social-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    expect((await join.linking.signIn('google', address)).outcome).toBe('/in');
    const joined = await join.linking.findPerson(address);
    expect(await join.roleOf(joined, automatic.organization.id)).toBe('member');

    const elsewhere = `social-${randomUUID().slice(0, 8)}@${inviteOnly.domain}`;
    expect((await join.linking.signIn('github', elsewhere, { id: 2 })).outcome).toBe('/in');
    const outsider = await join.linking.findPerson(elsewhere);
    expect(await join.auth.store.memberships.ofPerson(outsider.id)).toEqual([]);

    const unproven = `unproven-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    await join.linking.signIn('google', unproven, { id: 3, proof: 'unverified' });
    const unverified = await join.auth.store.people.byEmail(unproven);
    if (unverified !== undefined) {
      expect(await join.auth.store.memberships.ofPerson(unverified.id)).toEqual([]);
    }
  });

  test('[p10] a reset of a never-verified account at a domain with automatic join joins it; a reset of a verified account joins nobody', async () => {
    const join = await openFlow(dialect);
    const { automatic } = join;
    const address = `unverified-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    const { person } = await join.linking.signUp(address);
    expect(await join.roleOf(person, automatic.organization.id)).toBe(undefined);
    const chosen = join.newPassword();
    expect((await join.reset(await join.requestReset(address), chosen)).status).toBe(200);
    expect((await join.linking.findPerson(address)).emailVerified).toBe(true);
    expect(await join.roleOf(person, automatic.organization.id)).toBe('member');

    // Verified before the domain had its policy, as by a sign-up that came first.
    const verified: PuniPerson = {
      id: randomUUID(),
      name: 'Vera',
      email: `verified-${randomUUID().slice(0, 8)}@${automatic.domain}`,
      emailVerified: true,
    };
    await join.auth.store.people.add(verified);
    await join.auth.readPassword(verified);
    expect((await join.reset(await join.requestReset(verified.email), chosen)).status).toBe(200);
    expect(await join.auth.store.memberships.ofPerson(verified.id)).toEqual([]);
  });

  test('[p10] two requests to join at once by one person leave one open request, and both are answered by it', async () => {
    const join = await openFlow(dialect);
    const { inviteOnly } = join;
    const organization = inviteOnly.organization.id;
    const byAdmin = await join.auth.signInWithPassword(inviteOnly.admin);
    const rule = { mode: 'request-to-join' } as const;
    await join.setPolicy(byAdmin, organization, inviteOnly.domain, rule);
    const asking = await join.signUpAt(inviteOnly.domain);
    const byAsking = await join.auth.signInWithPassword(asking);
    await join.flow.openConnections(2);
    join.flow.meetAt(join.flow.createMeeting(2), join.auth.joinPolicyPorts.joinRequests, 'add');
    const answers = await Promise.all([
      join.requestToJoin(byAsking, organization),
      join.requestToJoin(byAsking.openTab(), organization),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    const [first, second] = answers.map(requestOf);
    expect(second?.id).toBe(first?.id ?? '');
    expect(await join.listRequests(byAdmin, organization)).toMatchObject({
      body: [{ id: first?.id, state: 'open' }],
    });
  });

  test('[p10] an approval and a refusal of one request at once end in one of the two', async () => {
    const join = await openFlow(dialect);
    const { inviteOnly } = join;
    const organization = inviteOnly.organization.id;
    const byAdmin = await join.auth.signInWithPassword(inviteOnly.admin);
    const byOwner = await join.auth.signInWithPassword(inviteOnly.owner);
    await join.setPolicy(byAdmin, organization, inviteOnly.domain, { mode: 'request-to-join' });
    const asking = await join.signUpAt(inviteOnly.domain);
    const byAsking = await join.auth.signInWithPassword(asking);
    const { id } = requestOf(await join.requestToJoin(byAsking, organization));
    await join.flow.openConnections(2);
    join.flow.meetAt(join.flow.createMeeting(2), join.auth.joinPolicyPorts.joinRequests, 'decide');
    const answers = await Promise.all([
      join.decide(byAdmin, organization, id, 'approval'),
      join.decide(byOwner, organization, id, 'refusal'),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = answers.find(({ status }) => status === 200);
    const state = requestOf(winner ?? { body: {} }).state;
    expect((await join.auth.joinPolicyPorts.joinRequests.byId(id))?.state).toBe(state);
    expect(await join.roleOf(asking, organization)).toBe(
      state === 'approved' ? 'member' : undefined,
    );
  });

  test('[p10] an automatic join at the same time as a change to invite only joins under the old policy or not at all', async () => {
    const join = await openFlow(dialect);
    const { automatic } = join;
    const organization = automatic.organization.id;
    const byAdmin = await join.auth.signInWithPassword(automatic.admin);
    const address = `racing-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    const browser = join.auth.openBrowser();
    const password = join.newPassword();
    const signedUp = await browser.send('POST', '/sign-up/email', {
      name: 'R',
      email: address,
      password,
    });
    expect(signedUp.ok).toBe(true);
    const { token } = await join.auth.readMail(address);
    await join.flow.openConnections(2);
    // The join waits, once it has read the policy, until the change is answered or 300 ms are over.
    const { promise: changed, resolve: answerChange } = Promise.withResolvers<undefined>();
    const { joinPolicies } = join.auth.joinPolicyPorts;
    const byKey = joinPolicies.byKey.bind(joinPolicies);
    const { promise: joinRead, resolve: readByJoin } = Promise.withResolvers<undefined>();
    const spy = spyOn(joinPolicies, 'byKey').mockImplementationOnce(async (key) => {
      const policy = await byKey(key);
      readByJoin(undefined);
      await Promise.race([changed, Bun.sleep(300)]);
      return policy;
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const order: string[] = [];
    const verifying = join.verify(browser, token, password).then((answer) => {
      order.push('verified');
      return answer;
    });
    await joinRead;
    const change = await join
      .setPolicy(byAdmin, organization, automatic.domain, { mode: 'invite-only' })
      .finally(() => {
        order.push('changed');
        answerChange(undefined);
      });
    expect(change.status).toBe(200);
    expect((await verifying).status).toBe(200);
    const person = await join.linking.findPerson(address);
    const role = await join.roleOf(person, organization);
    // Joined only where the join came first; never by a policy that was no longer there.
    expect(role === undefined || order[0] === 'verified').toBe(true);
    expect(role).toBe('member');
  });
});

describeOnEachDialect('join policies of verified domains, for SSO accounts', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  async function openSso() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openSsoFlow } = await import('./sso-flow.test-host');
    const flow = await openSsoFlow(dialect);
    const { automatic, inviteOnly } = flow.fixtures;
    const byAdmin = await flow.auth.signInWithPassword(automatic.admin);
    const byOtherAdmin = await flow.auth.signInWithPassword(inviteOnly.admin);
    return {
      ...flow,
      byAdmin,
      byOtherAdmin,
      connection: await flow.registerOwn(byAdmin, automatic.organization.id, automatic.domain),
      otherConnection: await flow.registerOwn(
        byOtherAdmin,
        inviteOnly.organization.id,
        inviteOnly.domain,
      ),
      roleOf: async (email: string, organization: string) => {
        const person = await flow.readPerson(email);
        if (person === undefined) throw new Error(`no account has ${email}`);
        return (await flow.auth.store.memberships.byKey({ organization, person: person.id }))?.role;
      },
    };
  }

  test('[p10] an SSO account made at a domain with automatic join joins; one at an invite-only or request-to-join domain joins nobody', async () => {
    const sso = await openSso();
    const { automatic, inviteOnly } = sso.fixtures;
    const email = `colleague-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    const signedIn = await sso.signInOwn(sso.connection, { sub: randomUUID(), name: 'C', email });
    expect(signedIn.outcome).toBe('/welcome');
    expect(await sso.roleOf(email, automatic.organization.id)).toBe('member');

    const other = `colleague-${randomUUID().slice(0, 8)}@${inviteOnly.domain}`;
    const claims = { sub: randomUUID(), name: 'D', email: other };
    expect((await sso.signInOwn(sso.otherConnection, claims)).outcome).toBe('/welcome');
    expect(await sso.roleOf(other, inviteOnly.organization.id)).toBe(undefined);
    const path = `/organizations/${inviteOnly.organization.id}/domains/${inviteOnly.domain}/join-policy`;
    const set = await sso.byOtherAdmin.ask('PUT', path, { mode: 'request-to-join' });
    expect(set.status).toBe(200);
    const third = `colleague-${randomUUID().slice(0, 8)}@${inviteOnly.domain}`;
    const thirdClaims = { sub: randomUUID(), name: 'E', email: third };
    expect((await sso.signInOwn(sso.otherConnection, thirdClaims)).outcome).toBe('/welcome');
    expect(await sso.roleOf(third, inviteOnly.organization.id)).toBe(undefined);
  });

  test('[p10] a person removed from an organization with automatic join signs in again by their linked SSO identity and is no member afterwards', async () => {
    const sso = await openSso();
    const { automatic } = sso.fixtures;
    const organization = automatic.organization.id;
    const email = `leaving-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    const claims = { sub: randomUUID(), name: 'L', email };
    expect((await sso.signInOwn(sso.connection, claims)).outcome).toBe('/welcome');
    expect(await sso.roleOf(email, organization)).toBe('member');
    const person = await sso.readPerson(email);
    const selected = await sso.byAdmin.ask('POST', `/organizations/${organization}/selection`);
    expect(selected.status).toBe(200);
    const removed = await sso.byAdmin.ask(
      'DELETE',
      `/organizations/${organization}/members/${person?.id ?? ''}`,
    );
    expect(removed.status).toBe(204);
    expect(await sso.roleOf(email, organization)).toBe(undefined);

    const again = await sso.signInOwn(sso.connection, claims);
    expect([again.outcome, await sso.readSignedIn(again.browser)]).toEqual(['/welcome', email]);
    expect(await sso.roleOf(email, organization)).toBe(undefined);
  });
});
