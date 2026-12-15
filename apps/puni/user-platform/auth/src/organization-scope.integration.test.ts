import { expect, onTestFinished, spyOn, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniGrantUseRepository, PuniPerson } from '@puni-monorepo/user-platform-ports';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { PuniTestBrowser } from './auth.test-host';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openMembershipFlow } = await import('./membership-flow.test-host');
  const auth = await openTestAuth({ dialect });
  const flow = await openMembershipFlow(auth);
  const { adapter } = await auth.auth.$context;
  const selfGrantOf = async (person: PuniPerson): Promise<PuniGrant> => {
    const [grant] = await flow.readSelfGrants(person);
    if (grant === undefined) throw new Error('the person has no self grant');
    return grant;
  };
  const lastUseOf = async (grant: PuniGrant['id']) => {
    const where = [{ field: 'id', value: grant }];
    const row = await adapter.findOne<{ readonly lastUsedAt: Date | null }>({
      model: 'grant',
      where,
    });
    return row?.lastUsedAt ?? undefined;
  };
  const changeGrant = (grant: PuniGrant['id'], update: Readonly<Record<string, unknown>>) =>
    adapter.updateMany({ model: 'grant', where: [{ field: 'id', value: grant }], update });
  const listMembers = async (browser: PuniTestBrowser, at = flow.organization.id) => {
    const answer = await browser.send('GET', `/organization/list-members?organizationId=${at}`);
    const body: unknown = await answer.json();
    return { status: answer.status, body };
  };
  /** The status and the error of an answer, as `refused` is written. */
  const outcomeOf = async (asked: Promise<{ readonly status: number; readonly body: unknown }>) => {
    const answer = await asked;
    return [answer.status, flow.errorOf(answer)];
  };
  return { auth, flow, selfGrantOf, lastUseOf, changeGrant, listMembers, outcomeOf };
}

const refused = [403, 'self-grant-required'];

/** Holds the next use of a self grant until `release`, and says when one has come. */
function holdNextUse(grants: PuniGrantUseRepository) {
  const { promise: come, resolve: arrive } = Promise.withResolvers<undefined>();
  const { promise: released, resolve: release } = Promise.withResolvers<undefined>();
  const original = grants.recordUse.bind(grants);
  const spy = spyOn(grants, 'recordUse').mockImplementationOnce(async (use) => {
    arrive(undefined);
    await released;
    return original(use);
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    come,
    release: () => {
      release(undefined);
    },
  };
}

describeOnEachDialect("the plugins' organization-scoped routes", (dialect) => {
  test('[p10] admit a live self grant of their organization and move its last use, which never moves back', async () => {
    const { flow, selfGrantOf, lastUseOf, changeGrant, listMembers } = await openFlow(dialect);
    const { member } = flow.fixtures.automatic;
    const before = new Date();
    const browser = await flow.signInAndSelect(member);
    const grant = await selfGrantOf(member);
    const selected = await lastUseOf(grant.id);
    expect(selected?.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);

    await Bun.sleep(5);
    expect((await listMembers(browser)).status).toBe(200);
    expect((await lastUseOf(grant.id))?.getTime()).toBeGreaterThan(Number(selected?.getTime()));

    const ahead = new Date(Date.now() + 30_000);
    await changeGrant(grant.id, { lastUsedAt: ahead });
    expect((await listMembers(browser)).status).toBe(200);
    expect(await lastUseOf(grant.id)).toEqual(ahead);
  });

  test("[p10] refuse a self grant that is missing, expired or another organization's, and a slug", async () => {
    const { auth, flow, selfGrantOf, changeGrant, listMembers, outcomeOf } =
      await openFlow(dialect);
    const other = flow.fixtures.inviteOnly.organization.id;
    const person = await flow.addMember('admin');
    await auth.join({ organization: other, person: person.id, role: 'admin' });

    const unselected = await auth.signInWithPassword(person);
    expect(await outcomeOf(listMembers(unselected))).toEqual(refused);

    const browser = await flow.signInAndSelect(person);
    expect((await listMembers(browser)).status).toBe(200);
    expect(await outcomeOf(listMembers(browser, other))).toEqual(refused);
    const bySlug = await browser.send('GET', '/organization/list-members?organizationSlug=acme');
    expect(bySlug.status).toBe(400);
    expect(await bySlug.json()).toMatchObject({ error: 'organization-id-required' });

    await changeGrant((await selfGrantOf(person)).id, { expiresAt: new Date(Date.now() - 1000) });
    expect(await outcomeOf(listMembers(browser))).toEqual(refused);
  });

  test('[p10] the connections listed are only those of the organization named, by a live self grant of it', async () => {
    const { flow } = await openFlow(dialect);
    const { owner } = flow.fixtures.automatic;
    const browser = await flow.signInAndSelect(owner);
    const connection = await flow.addConnection();
    await flow.addConnection(flow.fixtures.inviteOnly.organization.id);
    const unnamed = await browser.send('GET', '/sso/providers');
    expect(unnamed.status).toBe(403);
    const named = await browser.send(
      'GET',
      `/sso/providers?organizationId=${flow.organization.id}`,
    );
    expect(named.status).toBe(200);
    const { providers } = (await named.json()) as {
      readonly providers: readonly { readonly providerId: string }[];
    };
    expect(providers.map(({ providerId }) => providerId)).toEqual([connection]);
    const one = await browser.send('GET', `/sso/get-provider?providerId=${connection}`);
    expect(one.status).toBe(200);
  });

  test('[p10] a guarded request at the same time as its grant is revoked leaves it revoked and moves no last use', async () => {
    const { flow, selfGrantOf, lastUseOf, listMembers, outcomeOf } = await openFlow(dialect);
    const { owner, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const browser = await flow.signInAndSelect(member);
    const grant = await selfGrantOf(member);
    const selected = await lastUseOf(grant.id);
    await flow.openConnections(2);

    const held = holdNextUse(flow.membershipPorts.grants);
    const guarded = listMembers(browser);
    await held.come;
    expect((await flow.remove(byOwner, member)).status).toBe(204);
    held.release();
    expect(await outcomeOf(guarded)).toEqual(refused);
    expect((await flow.readGrant(grant.id))?.state).toBe('revoked');
    expect(await lastUseOf(grant.id)).toEqual(selected);
  });

  test('[p10] two guarded requests at once are both admitted and leave the latest use', async () => {
    const { flow, selfGrantOf, lastUseOf, listMembers } = await openFlow(dialect);
    const { member } = flow.fixtures.automatic;
    const browser = await flow.signInAndSelect(member);
    const grant = await selfGrantOf(member);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.grants, 'recordUse');
    const asked = new Date();
    const answers = await Promise.all([listMembers(browser), listMembers(browser.openTab())]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect((await lastUseOf(grant.id))?.getTime()).toBeGreaterThanOrEqual(asked.getTime());
    expect((await flow.readGrant(grant.id))?.state).toBe('active');
  });
});
