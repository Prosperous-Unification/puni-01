import { expect, onTestFinished, spyOn, test } from 'bun:test';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { PuniTestBrowser } from './auth.test-host';

const minuteMs = 60_000;

/** Auth on a clock the test moves forward, with flow 1's organizations and a person in both. */
async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openMembershipFlow } = await import('./membership-flow.test-host');
  const ahead = { ms: 0 };
  const auth = await openTestAuth({
    dialect,
    clock: { now: () => new Date(Date.now() + ahead.ms) },
  });
  const flow = await openMembershipFlow(auth);
  const { adapter } = await auth.auth.$context;
  const elsewhere = flow.fixtures.inviteOnly.organization.id;
  const person = await flow.addMember('member');
  await auth.join({ organization: elsewhere, person: person.id, role: 'member' });

  const ask = async (browser: PuniTestBrowser, method: string, path: string, body?: object) => {
    const answer = await browser.ask(method, path, body && { ...body });
    const text = await answer.text();
    return { status: answer.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
  };
  const policyPath = (at: string) => `/organizations/${at}/session-policy`;
  const outcomeOf = async (asked: Promise<{ readonly status: number; readonly body: unknown }>) => {
    const answer = await asked;
    return [answer.status, flow.errorOf(answer) ?? null];
  };
  const selfGrantIn = async (at: string) => {
    const grants = await auth.store.grants.activeOfPerson(person.id);
    const self = grants.find(({ kind, organization }) => kind === 'self' && organization === at);
    if (self === undefined) throw new Error(`the person has no self grant in ${at}`);
    return self;
  };
  return {
    auth,
    flow,
    person,
    elsewhere,
    /** Moves auth's clock to `minutes` after the test began. */
    moveClockTo: (minutes: number) => {
      ahead.ms = minutes * minuteMs;
    },
    readPolicy: (browser: PuniTestBrowser, at = flow.organization.id) =>
      ask(browser, 'GET', policyPath(at)),
    setPolicy: (browser: PuniTestBrowser, body: object, at = flow.organization.id) =>
      ask(browser, 'PUT', policyPath(at), body),
    /** As a plugin route that a live self grant guards answers it. */
    listMembers: async (browser: PuniTestBrowser, at = flow.organization.id) => {
      const answer = await browser.send('GET', `/organization/list-members?organizationId=${at}`);
      const body: unknown = await answer.json();
      return { status: answer.status, body };
    },
    outcomeOf,
    selfGrantIn,
    lastUseOf: async (grant: string) => {
      const where = [{ field: 'id', value: grant }];
      const row = await adapter.findOne<{ readonly lastUsedAt: Date | null }>({
        model: 'grant',
        where,
      });
      return row?.lastUsedAt ?? undefined;
    },
    signInAndSelectBoth: async (who: PuniPerson = person) => {
      const browser = await flow.signInAndSelect(who);
      expect((await flow.select(browser, elsewhere)).status).toBe(200);
      return browser;
    },
  };
}

/** Holds the next call of `method` of `repository`, one of auth's own, until `release`. */
function holdNextCall<Repository extends object>(
  repository: Repository,
  method: keyof Repository & string,
) {
  const { promise: come, resolve: arrive } = Promise.withResolvers<undefined>();
  const { promise: released, resolve: release } = Promise.withResolvers<undefined>();
  const original: unknown = repository[method];
  if (typeof original !== 'function') throw new Error(`${method} is no method`);
  const spy = spyOn(repository, method).mockImplementationOnce((async (...given: unknown[]) => {
    arrive(undefined);
    await released;
    const answer: unknown = await Reflect.apply(original, repository, given);
    return answer;
  }) as never);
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

const guardedRefusal = [403, 'self-grant-required'];
const defaults = { lifetimeSeconds: 604_800, idleTimeoutSeconds: 86_400 };

describeOnEachDialect("an organization's session policy", (dialect) => {
  test('[p10] holds its bounds and defaults, is set only by a role that permits it, and each change is logged', async () => {
    const { auth, flow, person, readPolicy, setPolicy, outcomeOf } = await openFlow(dialect);
    const { owner } = flow.fixtures.automatic;
    const byOwner = await auth.signInWithPassword(owner);
    const byMember = await auth.signInWithPassword(person);
    const byOutsider = await auth.signInWithPassword(flow.fixtures.outsider);

    expect(await readPolicy(byMember)).toEqual({ status: 200, body: defaults });
    expect(await outcomeOf(readPolicy(byOutsider))).toEqual([403, 'not-a-member']);
    const outside = [
      { lifetimeSeconds: 299, idleTimeoutSeconds: 600 },
      { lifetimeSeconds: 30 * 86_400 + 1, idleTimeoutSeconds: 600 },
      { lifetimeSeconds: 3600, idleTimeoutSeconds: 7 * 86_400 + 1 },
    ];
    for (const body of outside) {
      expect(await outcomeOf(setPolicy(byOwner, body))).toEqual([
        400,
        'session-policy-out-of-bounds',
      ]);
    }
    expect(await outcomeOf(setPolicy(byOwner, { lifetimeSeconds: 'long' }))).toEqual([
      400,
      'invalid-request',
    ]);
    const policy = { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 };
    expect(await outcomeOf(setPolicy(byMember, policy))).toEqual([403, 'not-permitted']);
    expect(await readPolicy(byMember)).toEqual({ status: 200, body: defaults });

    expect(await setPolicy(byOwner, policy)).toEqual({ status: 200, body: policy });
    expect(await readPolicy(byMember)).toEqual({ status: 200, body: policy });
    expect(await readPolicy(byMember, flow.fixtures.inviteOnly.organization.id)).toEqual({
      status: 200,
      body: defaults,
    });
    const logged = (await flow.readActivity()).filter(
      ({ action }) => action === 'session-policy.set',
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      actor: { kind: 'person', id: owner.id },
      target: `organization:${flow.organization.id}`,
      summary:
        'set the session policy from lifetime 604800 s, idle timeout 86400 s to lifetime 7200 s, idle timeout 600 s',
    });
  });

  test("[p10] a self grant unused for its organization's idle timeout lapses at a guarded request and at selection, while another organization's default goes on", async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, person, elsewhere, moveClockTo, setPolicy, listMembers, outcomeOf } =
      opened;
    const byOwner = await auth.signInWithPassword(flow.fixtures.automatic.owner);
    const idle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 600 };
    expect((await setPolicy(byOwner, idle)).status).toBe(200);
    const browser = await opened.signInAndSelectBoth();
    const lapsing = await opened.selfGrantIn(flow.organization.id);

    // Each use moves the idle timeout on: 14 minutes after the selection, 6 after the last use.
    moveClockTo(8);
    expect((await listMembers(browser)).status).toBe(200);
    moveClockTo(14);
    expect((await listMembers(browser)).status).toBe(200);

    moveClockTo(25);
    expect(await outcomeOf(listMembers(browser))).toEqual(guardedRefusal);
    expect((await flow.readGrant(lapsing.id))?.state).toBe('revoked');
    expect(await outcomeOf(flow.select(browser))).toEqual([401, 'self-grant-lapsed']);
    const selfGrants = await flow.readSelfGrants(person);
    expect(selfGrants.map(({ organization }) => organization)).toEqual([elsewhere]);
    expect((await listMembers(browser, elsewhere)).status).toBe(200);
    expect((await flow.select(browser, elsewhere)).status).toBe(200);
  });

  test("[p10] a self grant ends at its sign-in plus its organization's lifetime, set after it was made, while another organization's default goes on", async () => {
    const {
      auth,
      flow,
      elsewhere,
      moveClockTo,
      setPolicy,
      listMembers,
      outcomeOf,
      signInAndSelectBoth,
    } = await openFlow(dialect);
    const byOwner = await auth.signInWithPassword(flow.fixtures.automatic.owner);
    const signedIn = Date.now();
    const browser = await signInAndSelectBoth();
    const lifetime = { lifetimeSeconds: 3600, idleTimeoutSeconds: 86_400 };
    expect((await setPolicy(byOwner, lifetime)).status).toBe(200);

    moveClockTo(1);
    const cut = await flow.select(browser);
    expect(cut.status).toBe(200);
    const { expiresAt } = cut.body as { readonly expiresAt: string };
    expect(Math.abs(new Date(expiresAt).getTime() - signedIn - 60 * minuteMs)).toBeLessThan(5000);
    const other = await flow.select(browser, elsewhere);
    const { expiresAt: otherEnd } = other.body as { readonly expiresAt: string };
    expect(new Date(otherEnd).getTime() - signedIn).toBeGreaterThan(24 * 60 * minuteMs);

    moveClockTo(62);
    expect(await outcomeOf(listMembers(browser))).toEqual(guardedRefusal);
    expect(await outcomeOf(flow.select(browser))).toEqual([401, 'session-lifetime-ended']);
    expect((await listMembers(browser, elsewhere)).status).toBe(200);
  });

  test("[p10] a membership change is a use of the asker's self grant: it moves the idle timeout on, and one after a shortened idle timeout ended the grant is refused", async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, person, moveClockTo, setPolicy, outcomeOf, lastUseOf } = opened;
    const { owner } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const [grant] = await flow.readSelfGrants(owner);
    if (grant === undefined) throw new Error('the selection made no self grant');
    // Set after the selection, which stored the default day as the grant's idle deadline.
    const idle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 600 };
    expect((await setPolicy(await auth.signInWithPassword(owner), idle)).status).toBe(200);

    moveClockTo(8);
    expect((await flow.changeRole(byOwner, person, 'admin')).status).toBe(200);
    moveClockTo(14);
    expect((await flow.changeRole(byOwner, person, 'member')).status).toBe(200);
    expect((await lastUseOf(grant.id))?.getTime()).toBeGreaterThanOrEqual(
      Date.now() + 14 * minuteMs - 5000,
    );

    moveClockTo(25);
    expect(await outcomeOf(flow.changeRole(byOwner, person, 'admin'))).toEqual(guardedRefusal);
    expect((await flow.readGrant(grant.id))?.state).toBe('revoked');
    expect((await flow.readMembership(person))?.role).toBe('member');
  });

  test('[p10] after an idle timeout is lengthened, a self grant past the deadline its last use stored is refused alike by a guarded request, a selection and a membership change', async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, person, moveClockTo, setPolicy, listMembers, outcomeOf } = opened;
    const { owner } = flow.fixtures.automatic;
    const byPolicy = await auth.signInWithPassword(owner);
    const idle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 600 };
    expect((await setPolicy(byPolicy, idle)).status).toBe(200);
    // One session for each path, so that no path finds a grant another path lapsed.
    const byGuarded = await flow.signInAndSelect(owner);
    const bySelection = await flow.signInAndSelect(owner);
    const byChange = await flow.signInAndSelect(owner);
    const made = await flow.readSelfGrants(owner);
    expect(made).toHaveLength(3);

    moveClockTo(5);
    const longer = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 86_400 };
    expect((await setPolicy(byPolicy, longer)).status).toBe(200);
    moveClockTo(12);
    expect(await outcomeOf(flow.select(bySelection))).toEqual([401, 'self-grant-lapsed']);
    expect(await outcomeOf(listMembers(byGuarded))).toEqual(guardedRefusal);
    expect(await outcomeOf(flow.changeRole(byChange, person, 'admin'))).toEqual(guardedRefusal);
    expect(await flow.readSelfGrants(owner)).toEqual([]);
    for (const { id } of made) expect((await flow.readGrant(id))?.state).toBe('revoked');
    expect((await flow.readMembership(person))?.role).toBe('member');
  });

  test('[p10] a use past a shortened lifetime ends the self grant for good: after the lifetime is lengthened again, a selection, a guarded request and a membership change all refuse it', async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, person, moveClockTo, setPolicy, listMembers, outcomeOf } = opened;
    const { owner } = flow.fixtures.automatic;
    const byPolicy = await auth.signInWithPassword(owner);
    // One session for each path, each of whose grants a use past the lifetime has ended.
    const bySelection = await flow.signInAndSelect(owner);
    const byGuarded = await flow.signInAndSelect(owner);
    const byChange = await flow.signInAndSelect(owner);
    const made = await flow.readSelfGrants(owner);
    expect(made).toHaveLength(3);

    const short = { lifetimeSeconds: 300, idleTimeoutSeconds: 86_400 };
    expect((await setPolicy(byPolicy, short)).status).toBe(200);
    moveClockTo(6);
    for (const browser of [bySelection, byGuarded, byChange]) {
      expect(await outcomeOf(listMembers(browser))).toEqual(guardedRefusal);
    }
    for (const { id } of made) expect((await flow.readGrant(id))?.state).toBe('revoked');
    expect((await setPolicy(byPolicy, defaults)).status).toBe(200);

    moveClockTo(7);
    expect(await outcomeOf(flow.select(bySelection))).toEqual([401, 'self-grant-lapsed']);
    expect(await outcomeOf(listMembers(byGuarded))).toEqual(guardedRefusal);
    expect(await outcomeOf(flow.changeRole(byChange, person, 'admin'))).toEqual(guardedRefusal);
    expect(await flow.readSelfGrants(owner)).toEqual([]);
    expect((await flow.readMembership(person))?.role).toBe('member');
  });

  test('[p10] a use held while the idle lapse commits is refused, and leaves the grant lapsed with its last use where it was', async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, moveClockTo, setPolicy, listMembers, outcomeOf, lastUseOf } = opened;
    const byOwner = await auth.signInWithPassword(flow.fixtures.automatic.owner);
    const idle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 600 };
    expect((await setPolicy(byOwner, idle)).status).toBe(200);
    const browser = await opened.signInAndSelectBoth();
    const grant = await opened.selfGrantIn(flow.organization.id);
    const selected = await lastUseOf(grant.id);
    await flow.openConnections(2);

    moveClockTo(9.9);
    const held = holdNextCall(flow.membershipPorts.grants, 'recordUse');
    const use = listMembers(browser);
    await held.come;
    moveClockTo(10.1);
    expect(await outcomeOf(listMembers(browser.openTab()))).toEqual(guardedRefusal);
    held.release();
    expect(await outcomeOf(use)).toEqual(guardedRefusal);
    expect((await flow.readGrant(grant.id))?.state).toBe('revoked');
    expect(await lastUseOf(grant.id)).toEqual(selected);
  });

  test('[p10] a use that commits between a request finding the grant idle and its lapse keeps the grant live, and both are admitted', async () => {
    const opened = await openFlow(dialect);
    const { auth, flow, moveClockTo, setPolicy, listMembers, lastUseOf } = opened;
    const byOwner = await auth.signInWithPassword(flow.fixtures.automatic.owner);
    const idle = { lifetimeSeconds: 86_400, idleTimeoutSeconds: 600 };
    expect((await setPolicy(byOwner, idle)).status).toBe(200);
    const browser = await opened.signInAndSelectBoth();
    const grant = await opened.selfGrantIn(flow.organization.id);
    await flow.openConnections(2);

    const { grants } = flow.membershipPorts;
    moveClockTo(9.9);
    const early = holdNextCall(grants, 'useOf');
    const use = listMembers(browser);
    await early.come;
    moveClockTo(10.1);
    const lapse = holdNextCall(grants, 'lapse');
    const late = listMembers(browser.openTab());
    await lapse.come;
    early.release();
    expect((await use).status).toBe(200);
    lapse.release();
    expect((await late).status).toBe(200);
    expect((await flow.readGrant(grant.id))?.state).toBe('active');
    const lastUse = await lastUseOf(grant.id);
    expect(lastUse?.getTime()).toBeGreaterThanOrEqual(Date.now() + 10 * minuteMs - 5000);
  });

  test('[p10] two changes of the policy at once both commit, one after the other, each logged', async () => {
    const { auth, flow, setPolicy, readPolicy } = await openFlow(dialect);
    const { owner, admin } = flow.fixtures.automatic;
    const byOwner = await auth.signInWithPassword(owner);
    const byAdmin = await auth.signInWithPassword(admin);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.sessionPolicies, 'ofOrganization');
    const first = { lifetimeSeconds: 7200, idleTimeoutSeconds: 600 };
    const second = { lifetimeSeconds: 3600, idleTimeoutSeconds: 900 };
    const answers = await Promise.all([setPolicy(byOwner, first), setPolicy(byAdmin, second)]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    const { body } = await readPolicy(byOwner);
    const logged = (await flow.readActivity())
      .filter(({ action }) => action === 'session-policy.set')
      .map(({ summary }) => summary);
    expect(logged).toHaveLength(2);
    // The later change replaced what the earlier one set, and the policy is what it set.
    const [earlier, later] = logged.map((summary) => summary.split(' to ')[1]);
    expect(logged[1]).toContain(`from ${String(earlier)} to`);
    const worded = ({ lifetimeSeconds, idleTimeoutSeconds }: typeof first) =>
      `lifetime ${String(lifetimeSeconds)} s, idle timeout ${String(idleTimeoutSeconds)} s`;
    expect([first, second].find((policy) => worded(policy) === later)).toEqual(
      body as typeof first,
    );
  });
});
