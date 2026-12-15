import { randomUUID } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import type { PuniGrant, PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import { joinOrganization } from '@puni-monorepo/user-platform-organizations';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import { addFlow1Fixtures } from '@puni-monorepo/user-platform-testing';
import { openTestAuth, type PuniTestBrowser } from './auth.test-host';

type Auth = Awaited<ReturnType<typeof openTestAuth>>;

/**
 * How long the first request at a meeting waits for the others. Where a guard holds the others
 * back, it goes on alone once this is over, so a guard in place costs a test this time only.
 */
const meetingMs = 300;

/** Holds the first `count` that come to `meet` until all of them have, or `meetingMs` is over. */
function createMeeting(count: number) {
  const { promise: all, resolve } = Promise.withResolvers<undefined>();
  let come = 0;
  return async () => {
    come += 1;
    if (come === count) resolve(undefined);
    if (come <= count) await Promise.race([all, Bun.sleep(meetingMs)]);
  };
}

type Meeting = ReturnType<typeof createMeeting>;

function holdAt<Repository extends object>(
  meeting: Meeting,
  repository: Repository,
  method: keyof Repository & string,
): void {
  const original: unknown = repository[method];
  if (typeof original !== 'function') throw new Error(`${method} is no method`);
  const spy = spyOn(repository, method).mockImplementation((async (...given: unknown[]) => {
    await meeting();
    const answer: unknown = Reflect.apply(original, repository, given);
    return answer;
  }) as never);
  onTestFinished(() => {
    spy.mockRestore();
  });
}

/** Organizations, members and their browsers in `auth`, and auth's routes of membership. */
export async function openMembershipFlow(auth: Auth) {
  const { store, membershipPorts } = auth;
  const { adapter } = await auth.auth.$context;
  const fixtures = await addFlow1Fixtures(store);
  const { organization } = fixtures.automatic;
  const joinPorts = { ...store, clock: { now: () => new Date() } };

  /** A new verified person of no organization. */
  const addPerson = async (name = 'person') => {
    const person: PuniPerson = {
      id: randomUUID(),
      name,
      email: `${name}-${randomUUID().slice(0, 8)}@people.example`,
      emailVerified: true,
    };
    await store.people.add(person);
    return person;
  };
  /** A new verified person who joins the organization with `role`. */
  const addMember = async (role: PuniOrganizationRole, at = organization.id) => {
    const person = await addPerson(role);
    const join = { kind: 'join', organization: at, person: person.id, role } as const;
    await joinOrganization(joinPorts, { ...join, by: { kind: 'system' } });
    return person;
  };
  const ask = async (browser: PuniTestBrowser, method: string, path: string, body?: object) => {
    const answer = await browser.ask(method, path, body && { ...body });
    const text = await answer.text();
    return { status: answer.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
  };
  const errorOf = ({ body }: { readonly body: unknown }) =>
    typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;
  const of = (at = organization.id) => `/organizations/${at}`;

  return {
    fixtures,
    organization,
    addPerson,
    addMember,
    errorOf,
    /** Signs `person` in by password in a new browser and selects the organization there. */
    signInAndSelect: async (person: PuniPerson, at = organization.id) => {
      const browser = await auth.signInWithPassword(person);
      const selected = await ask(browser, 'POST', `${of(at)}/selection`);
      if (selected.status !== 200) throw new Error(`no selection: ${JSON.stringify(selected)}`);
      return browser;
    },
    create: (browser: PuniTestBrowser, body: object) =>
      ask(browser, 'POST', '/organizations', body),
    readOrganizationBySlug: (slug: string) =>
      adapter.findOne({ model: 'organization', where: [{ field: 'slug', value: slug }] }),
    select: (browser: PuniTestBrowser, at = organization.id) =>
      ask(browser, 'POST', `${of(at)}/selection`),
    remove: (browser: PuniTestBrowser, person: PuniPerson, at = organization.id) =>
      ask(browser, 'DELETE', `${of(at)}/members/${person.id}`),
    changeRole: (browser: PuniTestBrowser, person: PuniPerson, role: string) =>
      ask(browser, 'PATCH', `${of()}/members/${person.id}`, { role }),
    leave: (browser: PuniTestBrowser, at = organization.id) =>
      ask(browser, 'POST', `${of(at)}/leave`),
    deleteOrganization: (browser: PuniTestBrowser, at = organization.id) =>
      ask(browser, 'DELETE', of(at)),
    accept: (browser: PuniTestBrowser, invitation: string, at = organization.id) =>
      ask(browser, 'POST', `${of(at)}/invitations/${invitation}/acceptance`),
    /** An invitation as the plugin's invite route, which later leaves open, writes it. */
    addInvitation: async (email: string, role: PuniOrganizationRole = 'member') => {
      const id = randomUUID();
      await adapter.create({
        model: 'invitation',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          id,
          organizationId: organization.id,
          email,
          role,
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
          inviterId: fixtures.automatic.owner.id,
        },
        forceAllowId: true,
      });
      return id;
    },
    /** A connection of the organization, as the SSO plugin writes it. */
    addConnection: async (at = organization.id) => {
      const providerId = randomUUID();
      await adapter.create({
        model: 'ssoProvider',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          providerId,
          organizationId: at,
          userId: fixtures.automatic.owner.id,
          issuer: 'https://idp.example.test',
          domain: fixtures.automatic.domain,
        },
      });
      return providerId;
    },
    /** Every session of `person` becomes one that `connection` made. */
    stampSessions: async (person: PuniPerson, connection: string) => {
      const where = [{ field: 'userId', value: person.id }];
      await adapter.updateMany({ model: 'session', where, update: { ssoConnection: connection } });
    },
    addDelegation: async (person: PuniPerson, more: Partial<PuniGrant> = {}) => {
      const id = `grant_${randomUUID()}` as const;
      const soon = new Date(Date.now() + 60_000);
      await store.grants.add({
        id,
        kind: 'delegation',
        organization: organization.id,
        person: person.id,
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
        ...more,
      });
      return id;
    },
    readGrant: async (id: PuniGrant['id']) => store.grants.byId(id),
    readSelfGrants: async (person: PuniPerson) =>
      (await store.grants.activeOfPerson(person.id)).filter(({ kind }) => kind === 'self'),
    readMembership: (person: PuniPerson, at = organization.id) =>
      store.memberships.byKey({ organization: at, person: person.id }),
    readOwners: async (at = organization.id) =>
      (await store.memberships.ofOrganization(at)).filter(({ role }) => role === 'owner'),
    readActivity: (at = organization.id) => store.organizations.activityOf(at),
    /** A meeting of `count` requests, each held where it would first write. */
    createMeeting,
    /** Has the next calls of `method` of `repository`, one of auth's own, come to `meeting` first. */
    meetAt: holdAt,
    membershipPorts,
    /** Has the next write of the activity log fail, as a failure inside the change would. */
    failNextActivity: () => {
      const { organizations } = membershipPorts;
      const spy = spyOn(organizations, 'addActivity').mockImplementationOnce(() =>
        Promise.reject(new Error('the activity log refused the row')),
      );
      onTestFinished(() => {
        spy.mockRestore();
      });
    },
    openConnections: (count: number) =>
      store.openConnections({ count, read: () => auth.read('/ready') }),
  };
}
