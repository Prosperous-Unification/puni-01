import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openRolloutFlow } = await import('./rollout-flow.test-host');
  return openRolloutFlow(dialect);
}

const named = (error: string) => ({ error, error_description: expect.any(String) as string });
const reauthenticationRequired = (ways: readonly string[]) => ({
  status: 403,
  body: { ...named('reauthentication-required'), ways },
});
const start = { callbackUrl: '/linked', errorUrl: '/refused' };
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

describeOnEachDialect('the guided SSO rollout', (dialect) => {
  test("[p10] off becomes available only by the admin's own SSO sign-in, never enforced straight away, and nothing switches on by itself", async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, automaticAdmin, organization } = flow;
    expect(await flow.move(automaticAdmin, 'enforced')).toEqual({
      status: 409,
      body: named('rollout-step-skipped'),
    });
    // A connection exists, but the admin's session was made by a password.
    expect(await flow.move(automaticAdmin, 'available')).toEqual({
      status: 403,
      body: named('sso-sign-in-required'),
    });
    const byMember = await auth.signInWithPassword(automatic.member);
    expect(await flow.move(byMember, 'available')).toEqual({
      status: 403,
      body: named('not-permitted'),
    });
    expect((await flow.readRollout(automaticAdmin)).body).toMatchObject({ state: 'off' });

    const bySso = await flow.openSso();
    expect(await flow.readActions()).toContain('rollout.moved');
    expect(await flow.move(bySso, 'enforced')).toEqual({
      status: 409,
      body: named('enforcement-not-served'),
    });
    await auth.checkDomains();
    await auth.sendGraceReminders();
    expect((await flow.readRollout(bySso)).body).toMatchObject({
      organization,
      state: 'available',
    });
    expect((await flow.readActions()).filter((action) => action === 'rollout.moved')).toHaveLength(
      1,
    );
  });

  test('[p10] a member asked to link does so through the prompt and keeps the account; the admin sees linked state; the grace date reminds the others in the file outbox', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, connections, organization } = flow;
    const bySso = await flow.openSso();
    const byMember = await auth.signInWithPassword(automatic.member);
    const prompt = { organization, connection: connections.automatic };
    expect(await flow.readPrompts(byMember)).toEqual({ status: 200, body: [prompt] });
    const promptPath = `/organizations/${organization}/link-prompt/links`;
    expect(await flow.link(byMember, promptPath, automatic.member.email)).toBe('/linked');
    const { sub } = flow.claimsOf(automatic.member.email);
    expect(await flow.readLinked(connections.automatic)).toMatchObject({
      [sub]: automatic.member.id,
    });
    expect(await flow.isMember(organization, automatic.member.id)).toBe(true);
    expect(await flow.readPrompts(byMember)).toEqual({ status: 200, body: [] });

    const byOwner = await auth.signInWithPassword(automatic.owner);
    expect(await flow.readPrompts(byOwner)).toEqual({ status: 200, body: [prompt] });
    const postponed = await byOwner.ask(
      'POST',
      `/organizations/${organization}/link-prompt/postponement`,
    );
    expect(postponed.status).toBe(200);
    expect(await flow.readPrompts(byOwner)).toEqual({ status: 200, body: [] });
    expect((await flow.readRollout(byMember)).body).toEqual(named('not-permitted'));
    const { body } = await flow.readRollout(bySso);
    expect(body).toMatchObject({
      state: 'available',
      members: expect.arrayContaining([
        expect.objectContaining({ person: automatic.admin.id, isLinked: true }),
        expect.objectContaining({ person: automatic.member.id, isLinked: true }),
        expect.objectContaining({
          person: automatic.owner.id,
          isLinked: false,
          isPostponed: true,
        }),
      ]) as unknown,
    });

    const graceDate = inDays(3).toISOString();
    const set = await bySso.ask('PUT', `/organizations/${organization}/rollout/grace-date`, {
      graceDate,
    });
    expect(await flow.readAnswer(set)).toEqual({
      status: 200,
      body: { organization, state: 'available', graceDate },
    });
    const people = [automatic.owner, automatic.admin, automatic.member];
    const before = await flow.countMails(people);
    expect(await auth.sendGraceReminders()).toBe(1);
    expect(await auth.sendGraceReminders()).toBe(0);
    const after = await flow.countMails(people);
    expect(after.map((count, index) => count - (before[index] ?? 0))).toEqual([1, 0, 0]);
    const actions = await flow.readActions();
    expect(actions.filter((action) => action.startsWith('rollout.'))).toEqual([
      'rollout.moved',
      'rollout.grace-date-set',
      'rollout.grace-reminder',
    ]);
  });

  test('[p10] two state changes at once are judged one after the other', async () => {
    const flow = await openFlow(dialect);
    const { automatic } = flow;
    const linked = await flow.link(
      flow.automaticAdmin,
      `/sso-connections/${flow.connections.automatic}/links`,
      automatic.admin.email,
    );
    expect(linked).toBe('/linked');
    const bySso = await flow.signInBySso(automatic.admin.email);
    await flow.openConnections(2);
    flow.meetAtRolloutRead(2);
    const answers = await Promise.all([
      flow.move(bySso, 'available'),
      flow.move(bySso.openTab(), 'available'),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect((await flow.readActions()).filter((action) => action === 'rollout.moved')).toHaveLength(
      1,
    );
  });

  test('[p10] the daily job run twice at once sends a reminder once', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, organization } = flow;
    const bySso = await flow.openSso();
    const set = await bySso.ask('PUT', `/organizations/${organization}/rollout/grace-date`, {
      graceDate: inDays(1).toISOString(),
    });
    expect(set.status).toBe(200);
    const people = [automatic.owner, automatic.member];
    const before = await flow.countMails(people);
    // The job is started by hand, after the connections are open, since they are counted by the database.
    await flow.openConnections(2);
    flow.meetAtRolloutRead(2);
    const sent = await Promise.all([auth.sendGraceReminders(), auth.sendGraceReminders()]);
    expect(sent.sort()).toEqual([0, 2]);
    const after = await flow.countMails(people);
    expect(after.map((count, index) => count - (before[index] ?? 0))).toEqual([1, 1]);
    const actions = await flow.readActions();
    expect(actions.filter((action) => action === 'rollout.grace-reminder')).toHaveLength(1);
  });

  test('[p10] a session that did not just re-authenticate starts no link by any route that makes one, until its password; a confined session starts none however fresh', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, connections, organization } = flow;
    await flow.openSso();
    const saml = await flow.addSamlConnection();
    const byMember = await auth.signInWithPassword(automatic.member);
    const routes = [
      `/sso-connections/${connections.automatic}/links`,
      `/sso-connections/${saml}/links`,
      `/organizations/${organization}/link-prompt/links`,
    ];
    const startAll = async () => {
      const answers = [];
      for (const path of routes) {
        const { status, body } = await flow.readAnswer(await byMember.ask('POST', path, start));
        answers.push({ status, body: status === 200 ? 'started' : body });
      }
      return answers;
    };
    await flow.ageSession(byMember);
    const refused = reauthenticationRequired(['password', 'sign-in']);
    expect(await startAll()).toEqual([refused, refused, refused]);
    expect(await flow.readIntents()).toEqual([]);

    const password = await auth.readPassword(automatic.member);
    expect(await flow.reauthenticate(byMember, flow.newPassword())).toEqual({
      status: 403,
      body: named('invalid-password'),
    });
    expect(await startAll()).toEqual([refused, refused, refused]);
    expect((await flow.reauthenticate(byMember, password)).status).toBe(200);
    const started = { status: 200, body: 'started' };
    expect(await startAll()).toEqual([started, started, started]);
    expect(await flow.readIntents()).toHaveLength(3);

    await flow.confineSession(byMember);
    const confined = { status: 403, body: named('sso-session-confined') };
    expect(await startAll()).toEqual([confined, confined, confined]);
    expect(await flow.reauthenticate(byMember, password)).toEqual(confined);
    expect(await flow.readIntents()).toHaveLength(3);
  });

  test('[p10] a wrong password counts against the sign-in limit; a passkey registration’s session did not re-authenticate; the link-only sign-in still links without a session', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, connections } = flow;
    const linkPath = `/sso-connections/${connections.automatic}/links`;
    const byMember = await auth.signInWithPassword(automatic.member);
    const answers: number[] = [];
    for (let call = 0; call < 11 && !answers.includes(429); call += 1) {
      answers.push((await flow.reauthenticate(byMember, flow.newPassword())).status);
    }
    expect(answers.at(-1)).toBe(429);
    expect(new Set(answers.slice(0, -1))).toEqual(new Set([403]));
    // On the counters of the ordinary sign-in: the right password is limited there too.
    const password = await auth.readPassword(automatic.member);
    const ordinary = await auth.openBrowser().send('POST', '/sign-in/email', {
      email: automatic.member.email,
      password,
    });
    expect(ordinary.status).toBe(429);

    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openPasskeyFlow } = await import('./passkey-flow.test-host');
    const passkeys = openPasskeyFlow(auth);
    const byOwner = await auth.signInWithPassword(automatic.owner);
    const signedIn = await flow.sessionOf(byOwner);
    const register = await passkeys.prepare(byOwner, await passkeys.createAuthenticator());
    expect((await register({ createSession: true })).status).toBe(200);
    expect(await flow.sessionOf(byOwner)).not.toBe(signedIn);
    expect(await flow.readReauthenticatedAt(byOwner)).toBeUndefined();
    const fromRegistration = await flow.readAnswer(await byOwner.ask('POST', linkPath, start));
    expect(fromRegistration).toEqual(reauthenticationRequired(['password', 'sign-in']));

    const person = await flow.addPerson(automatic.domain);
    await flow.setRollout(flow.organization, 'enforced');
    const { browser, page } = await flow.startByPassword(person);
    expect(await flow.comeBack(browser, page, flow.claimsOf(person.email))).toBe('/linked');
    const { sub } = flow.claimsOf(person.email);
    expect(await flow.readLinked(connections.automatic)).toMatchObject({ [sub]: person.id });
  });

  test('[p10] at an enforcing domain the password re-authenticates nothing and is refused unchecked; a new sign-in through the connection counts, also for one who never had a password', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, organization } = flow;
    const saml = await flow.addSamlConnection();
    await flow.setRollout(organization, 'enforced');
    const member = automatic.member;
    const password = await auth.readPassword(member);
    const byPassword = auth.openBrowser();
    // A password signs nobody at the domain in any more, so the session is a fixture.
    await auth.addSessionIn(byPassword, member.id);
    const checks = await flow.countPasswordChecks();
    expect(await flow.reauthenticate(byPassword, password)).toEqual(
      reauthenticationRequired(['sign-in']),
    );
    expect(checks()).toBe(0);
    expect(await flow.readReauthenticatedAt(byPassword)).toBeUndefined();

    // The member links by the link-only sign-in, and then signs in through the connection.
    const { browser, page } = await flow.startByPassword(member);
    expect(await flow.comeBack(browser, page, flow.claimsOf(member.email))).toBe('/linked');
    const bySso = await flow.signInBySso(member.email);
    const samlLink = `/sso-connections/${saml}/links`;
    for (const by of [bySso, await flow.signInBySso(`never-${randomUUID()}@${automatic.domain}`)]) {
      const at = await flow.readReauthenticatedAt(by);
      expect(Date.now() - (at?.getTime() ?? 0)).toBeLessThan(60_000);
      const linking = await by.ask('POST', samlLink, start);
      const answered = { status: linking.status, text: await linking.text() };
      expect(answered).toMatchObject({
        status: 200,
        text: expect.stringContaining('url') as string,
      });
    }
  });
});
