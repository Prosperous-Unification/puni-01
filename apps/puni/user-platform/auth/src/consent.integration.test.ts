import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'bun:test';
import { describeOnEachDialect, readRawRows } from '@puni-monorepo/user-platform-testing';

/** How far auth's clock runs ahead of the machine's: a case moves it past a delegation's end. */
let clockShift = 0;
const clock = { now: () => new Date(Date.now() + clockShift) };
beforeEach(() => {
  clockShift = 0;
});

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openConsentFlow } = await import('./consent-flow.test-host');
  const flow = await openConsentFlow(dialect, { clock });
  const { store } = flow;
  /** An agent of `owner` in org-a, as an earlier consent would have made it. */
  const addAgent = async (owner: string, name: string) => {
    const id = `agent_${randomUUID()}`;
    await store.agents.add({ id, kind: 'ai_agent', name, organization: 'org-a', owner });
    return id;
  };
  /** A person of org-a with `role`, signed in by password in a browser of their own. */
  const addMember = async (role: 'owner' | 'admin' | 'member') => {
    const person = await store.signUpVerified({
      name: role,
      email: `${role}-${randomUUID().slice(0, 8)}@people.example`,
    });
    await store.memberships.add({ organization: 'org-a', person: person.id, role });
    return { person, browser: await flow.signInWithPassword(person) };
  };
  /** The delegations, without the self grants of selections. */
  const readGrants = async () =>
    (await readRawRows(store, 'grant', ['kind', 'agent', 'consentReference', 'state']))
      .filter(({ kind }) => kind === 'delegation')
      .map(({ agent, consentReference, state }) => ({ agent, consentReference, state }));
  const readConsents = () => readRawRows(store, 'oauthConsent', ['referenceId']);
  const readAgents = () => readRawRows(store, 'agent', ['id', 'implicitPerson', 'implicitClient']);
  /** org-a's setting, as its dcrAllowed column holds it. */
  const readDcrSetting = async () => {
    const [row] = await readRawRows(store, 'organization', ['dcrAllowed']);
    return row?.['dcrAllowed'] === true || row?.['dcrAllowed'] === 1 ? 'allowed' : 'refused';
  };
  return { ...flow, addAgent, addMember, readGrants, readConsents, readAgents, readDcrSetting };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** Ada's reset token, mailed as a reset page would ask for it. */
async function requestReset(flow: Flow): Promise<string> {
  const answer = await flow.openBrowser().send('POST', '/request-password-reset', {
    email: flow.ada.email,
  });
  if (!answer.ok) throw new Error(`the reset was not asked: ${await answer.text()}`);
  return (await flow.readMail(flow.ada.email)).token;
}

const resetWith = (flow: Flow, token: string) =>
  flow.openBrowser().ask('POST', '/reset-password', {
    token,
    newPassword: randomBytes(16).toString('hex'),
  });

describeOnEachDialect('MCP consent', (dialect) => {
  test('[p10] every authorize reaches the consent page, and each of the three choices makes its agent and delegation', async () => {
    const flow = await openFlow(dialect);
    expect((await flow.startAuthorize()).page.pathname).toBe('/consent');
    const scribe = await flow.addAgent(flow.ada.id, 'Scribe');

    const existing = await flow.delegate(flow, { agent: scribe });
    expect(existing.claims).toMatchObject({ sub: scribe, act: { sub: flow.ada.id } });

    const made = await flow.delegate(flow, { new_agent_name: 'Reader' });
    const reader = await flow.store.agents.byId(String(made.claims?.sub));
    expect(reader).toMatchObject({ name: 'Reader', owner: flow.ada.id, organization: 'org-a' });

    const themself = await flow.delegate(flow, { as_themself: true });
    const again = await flow.delegate(flow, { as_themself: true });
    const implicit = await flow.store.agents.byId(String(themself.claims?.sub));
    expect(implicit).toMatchObject({
      owner: flow.ada.id,
      organization: 'org-a',
      implicitFor: { person: flow.ada.id, client: flow.client },
    });
    expect(again.claims?.sub).toBe(implicit?.id);
    expect(themself.claims).toMatchObject({ sub_profile: 'ai_agent', act: { sub: flow.ada.id } });

    const grants = await flow.readGrants();
    const expected = [scribe, reader?.id, implicit?.id, implicit?.id];
    expect(grants.map(({ agent }) => agent).toSorted()).toEqual(expected.toSorted());
    expect(grants.map(({ state }) => state)).toEqual(['active', 'active', 'active', 'active']);
  });

  test('[p10] a redemption refused after the checks of the code makes neither the agent nor the delegation', async () => {
    const flow = await openFlow(dialect);
    const { oauthQuery } = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, oauthQuery, { new_agent_name: 'Ghost' }),
    );
    expect((await flow.redeem(code, 'w'.repeat(43))).status).toBe(400);
    expect([await flow.readAgents(), await flow.readGrants()]).toEqual([[], []]);
  });

  test("[p10] another person's agent is refused, and so is a password session where the organization enforces SSO", async () => {
    const flow = await openFlow(dialect);
    const bob = await flow.addMember('member');
    const bobs = await flow.addAgent(bob.person.id, 'Bob’s');
    const { oauthQuery } = await flow.startAuthorize();
    const refused = await flow.choose(flow, oauthQuery, { agent: bobs });
    expect([refused.status, await refused.json()]).toMatchObject([
      403,
      { error: 'agent-not-yours' },
    ]);

    // The route that sets it is 050.11's.
    await flow.rolloutPorts.rolloutSettings.save({ organization: 'org-a', state: 'enforced' });
    const enforced = await flow.choose(flow, oauthQuery, { new_agent_name: 'Scribe' });
    expect([enforced.status, await enforced.json()]).toMatchObject([
      403,
      { error: 'sso-required' },
    ]);
    expect(await flow.readChoices()).toEqual([]);
  });

  test('[p10] a client that asks to skip consent is refused at registration', async () => {
    const flow = await openFlow(dialect);
    const answer = await flow.http.handle(
      new Request('http://auth.example.test/api/auth/oauth2/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Eager',
          redirect_uris: ['https://eager.example.test/callback'],
          token_endpoint_auth_method: 'none',
          skip_consent: true,
        }),
      }),
    );
    expect(answer.status).toBe(400);
    const names = await readRawRows(flow.store, 'oauthClient', ['name', 'skipConsent']);
    expect(names.filter(({ name }) => name === 'Eager')).toEqual([]);
  });

  test('[p10] a client that registered itself is refused, at consent and at redemption, where the organization turned DCR off', async () => {
    const flow = await openFlow(dialect);
    const admin = await flow.addMember('admin');
    const before = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, before.oauthQuery, { new_agent_name: 'Early' }),
    );
    const off = await admin.browser.ask('PUT', '/organizations/org-a/dcr-setting', {
      dcr: 'refused',
    });
    expect(off.status).toBe(200);

    const { oauthQuery } = await flow.startAuthorize();
    const refused = await flow.choose(flow, oauthQuery, { new_agent_name: 'Late' });
    expect([refused.status, await refused.json()]).toMatchObject([403, { error: 'dcr-refused' }]);
    const redeemed = await flow.redeem(code, before.verifier);
    expect([redeemed.status, await redeemed.json()]).toMatchObject([
      400,
      { error: 'invalid_grant' },
    ]);
    expect(await flow.readGrants()).toEqual([]);
  });

  test('[p10] a delegation past its end is revoked at its next refresh, and its consent row deleted', async () => {
    const flow = await openFlow(dialect);
    const { token, refreshToken } = await flow.delegate(flow, { new_agent_name: 'Scribe' });
    const [{ id: choice } = { id: '' }] = await flow.readChoices();
    expect(await flow.readConsents()).toEqual([{ referenceId: choice }]);

    // Past the platform's longest lifetime, which bounds an organization that has set none.
    clockShift = 31 * 24 * 60 * 60 * 1000;
    const ended = await flow.refresh(refreshToken ?? '');
    expect([ended.status, await ended.json()]).toMatchObject([400, { error: 'invalid_grant' }]);
    expect(await flow.readGrants()).toEqual([
      { agent: expect.any(String) as string, consentReference: choice, state: 'revoked' },
    ]);
    expect(await flow.readConsents()).toEqual([]);
    expect(await flow.isActive(token ?? '')).toBe(false);
  });

  test('[p10] the daily job revokes a delegation past its end that no refresh met, and deletes its consent row', async () => {
    const flow = await openFlow(dialect);
    const { token } = await flow.delegate(flow, { new_agent_name: 'Scribe' });
    const [{ id: choice } = { id: '' }] = await flow.readChoices();

    // Past the platform's longest lifetime, which bounds an organization that has set none.
    clockShift = 31 * 24 * 60 * 60 * 1000;
    expect(await flow.endExpiredDelegations()).toBe(1);
    expect(await flow.readGrants()).toEqual([
      { agent: expect.any(String) as string, consentReference: choice, state: 'revoked' },
    ]);
    expect(await flow.readConsents()).toEqual([]);
    expect(await flow.isActive(token ?? '')).toBe(false);
  });

  test('[p10] the daily job leaves a delegation within its lifetime, and a second run changes nothing', async () => {
    const flow = await openFlow(dialect);
    const { token } = await flow.delegate(flow, { new_agent_name: 'Scribe' });
    const [{ id: choice } = { id: '' }] = await flow.readChoices();
    const live = { agent: expect.any(String) as string, consentReference: choice, state: 'active' };

    expect(await flow.endExpiredDelegations()).toBe(0);
    expect(await flow.readGrants()).toEqual([live]);
    expect(await flow.readConsents()).toEqual([{ referenceId: choice }]);
    expect(await flow.isActive(token ?? '')).toBe(true);

    clockShift = 31 * 24 * 60 * 60 * 1000;
    expect(await flow.endExpiredDelegations()).toBe(1);
    const readVersions = async () =>
      (await readRawRows(flow.store, 'grant', ['kind', 'version'])).filter(
        ({ kind }) => kind === 'delegation',
      );
    const ended = await readVersions();
    expect(await flow.endExpiredDelegations()).toBe(0);
    expect(await readVersions()).toEqual(ended);
    expect((await flow.readGrants()).map(({ state }) => state)).toEqual(['revoked']);
    expect(await flow.readConsents()).toEqual([]);
  });

  test('[p10] removing a member revokes their delegation and deletes its consent row', async () => {
    const flow = await openFlow(dialect);
    const owner = await flow.addMember('owner');
    await flow.delegate(flow, { new_agent_name: 'Scribe' });
    const [{ id: choice } = { id: '' }] = await flow.readChoices();
    expect(await flow.readConsents()).toEqual([{ referenceId: choice }]);

    expect((await owner.browser.ask('POST', '/organizations/org-a/selection')).status).toBe(200);
    const removed = await owner.browser.ask(
      'DELETE',
      `/organizations/org-a/members/${flow.ada.id}`,
    );
    expect(removed.status).toBe(204);
    expect((await flow.readGrants()).map(({ state }) => state)).toEqual(['revoked']);
    expect(await flow.readConsents()).toEqual([]);
  });

  test("[p10] 'as themself' redeemed in two sessions at once makes one implicit agent, and both get a delegation for it", async () => {
    const flow = await openFlow(dialect);
    const other = flow.openBrowser();
    await flow.addSessionIn(other, flow.ada.id);
    const codes = await Promise.all(
      [flow, other].map(async (browser) => {
        const { oauthQuery, verifier } = await flow.startAuthorize(browser);
        const code = await flow.codeOf(
          await flow.choose(browser, oauthQuery, { as_themself: true }),
        );
        return { code, verifier };
      }),
    );
    await flow.openConnections(2);
    const answers = await Promise.all(
      codes.map(({ code, verifier }) => flow.redeem(code, verifier)),
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    const subjects = await Promise.all(
      answers.map(async (answer) => {
        const { access_token: token } = (await answer.json()) as { readonly access_token: string };
        return (await flow.claimsOf(token)).sub;
      }),
    );
    const agents = await flow.readAgents();
    expect(agents).toEqual([
      { id: subjects[0], implicitPerson: flow.ada.id, implicitClient: flow.client },
    ]);
    expect(subjects[1]).toBe(subjects[0]);
  });

  test('[p10] one pending choice redeemed twice at once makes one delegation and one token', async () => {
    const flow = await openFlow(dialect);
    const { oauthQuery, verifier } = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, oauthQuery, { new_agent_name: 'Twice' }),
    );
    await flow.openConnections(2);
    const answers = await Promise.all([flow.redeem(code, verifier), flow.redeem(code, verifier)]);
    const statuses = answers.map(({ status }) => status).toSorted();
    expect(statuses).toEqual([200, 400]);
    const refused = answers.find(({ status }) => status === 400);
    expect(await refused?.json()).toMatchObject({ error: 'invalid_grant' });
    expect(await flow.readGrants()).toHaveLength(1);
    expect((await flow.readAgents()).length).toBe(1);
  });

  test('[p10] a code consented to before a password reset makes no delegation after it', async () => {
    const flow = await openFlow(dialect);
    const { oauthQuery, verifier } = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, oauthQuery, { new_agent_name: 'Stale' }),
    );
    expect((await resetWith(flow, await requestReset(flow))).status).toBe(200);
    const answer = await flow.redeem(code, verifier);
    expect([answer.status, await answer.json()]).toMatchObject([400, { error: 'invalid_grant' }]);
    expect([await flow.readAgents(), await flow.readGrants()]).toEqual([[], []]);
  });

  test('[p10] a code redeemed at the same time as a password reset leaves no live delegation', async () => {
    const flow = await openFlow(dialect);
    const { oauthQuery, verifier } = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, oauthQuery, { new_agent_name: 'Racer' }),
    );
    const token = await requestReset(flow);
    await flow.openConnections(2);
    const [redeemed, reset] = await Promise.all([
      flow.redeem(code, verifier),
      resetWith(flow, token),
    ]);
    expect(reset.status).toBe(200);
    expect([200, 400]).toContain(redeemed.status);
    const grants = await flow.readGrants();
    expect(grants.filter(({ state }) => state === 'active')).toEqual([]);
    expect(grants).toHaveLength(redeemed.status === 200 ? 1 : 0);
  });

  test('[p10] the next introspection of a delegation made before a password reset answers inactive', async () => {
    const flow = await openFlow(dialect);
    const { token } = await flow.delegate(flow, { new_agent_name: 'Scribe' });
    expect(await flow.isActive(token ?? '')).toBe(true);
    expect((await resetWith(flow, await requestReset(flow))).status).toBe(200);
    expect(await flow.isActive(token ?? '')).toBe(false);
  });

  test('[p10] DCR is allowed in a new organization, and its owner or an admin turns it off and on with a log row, a member cannot', async () => {
    const flow = await openFlow(dialect);
    expect(await flow.readDcrSetting()).toBe('allowed');
    const set = (browser: Flow, dcr: string) =>
      browser.ask('PUT', '/organizations/org-a/dcr-setting', { dcr });
    const refused = await set(flow, 'refused');
    expect([refused.status, await refused.json()]).toMatchObject([403, { error: 'not-permitted' }]);
    expect(await flow.readDcrSetting()).toBe('allowed');

    const admin = await flow.addMember('admin');
    const owner = await flow.addMember('owner');
    expect(
      (await admin.browser.ask('PUT', '/organizations/org-a/dcr-setting', { dcr: 'refused' }))
        .status,
    ).toBe(200);
    expect(await flow.readDcrSetting()).toBe('refused');
    const on = await owner.browser.ask('PUT', '/organizations/org-a/dcr-setting', {
      dcr: 'allowed',
    });
    expect([on.status, await on.json()]).toEqual([200, { dcr: 'allowed' }]);
    expect(await flow.readDcrSetting()).toBe('allowed');

    const logged = (await flow.store.organizations.activityOf('org-a')).filter(
      ({ action }) => action === 'dcr-setting.set',
    );
    expect(logged.map(({ actor, summary }) => ({ actor, summary }))).toEqual([
      {
        actor: { kind: 'person', id: admin.person.id },
        summary: 'set dynamic client registration from allowed to refused',
      },
      {
        actor: { kind: 'person', id: owner.person.id },
        summary: 'set dynamic client registration from refused to allowed',
      },
    ]);
  });

  test("[p10] the organization picker lists the person's organizations and the agents they own there", async () => {
    const flow = await openFlow(dialect);
    const scribe = await flow.addAgent(flow.ada.id, 'Scribe');
    await flow.delegate(flow, { as_themself: true });
    // As the consent page's script asks it in Chromium, which sends no Origin on a same-origin GET.
    const answer = await flow.readAsPage('/consent-options');
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      organizations: [{ id: 'org-a', name: 'A', agents: [{ id: scribe, name: 'Scribe' }] }],
    });
  });
});
