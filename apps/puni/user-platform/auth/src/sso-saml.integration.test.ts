import { expect, onTestFinished, setDefaultTimeout, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSsoFlow } = await import('./sso-flow.test-host');
  const flow = await openSsoFlow(dialect);
  const { automatic } = flow.fixtures;
  const admin = await flow.auth.signInWithPassword(automatic.admin);
  return {
    ...flow,
    ...automatic,
    adminBrowser: admin,
    connection: await flow.registerSaml(admin, automatic.organization.id, automatic.domain),
    /** A person of the realm with a new address at the organization's domain. */
    addColleague: () =>
      flow.realm.addPerson({ email: `colleague-${randomUUID()}@${automatic.domain}` }),
  };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** better-auth reads the origins it trusts from the environment, as auth's process is started with it. */
function trustOrigin(origin: string): void {
  const name = 'BETTER_AUTH_TRUSTED_ORIGINS';
  const before = process.env[name];
  process.env[name] = origin;
  onTestFinished(() => {
    if (before === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = before;
  });
}

/** Whether the plugin still holds the AuthnRequest of `page`, the provider's, for a response. */
async function isAwaited({ auth }: Flow, page: string): Promise<boolean> {
  const sent = new URL(page).searchParams.get('SAMLRequest') ?? '';
  const request = inflateRawSync(Buffer.from(sent, 'base64')).toString();
  const [, id = ''] = /\bID="([^"]+)"/u.exec(request) ?? [];
  expect(id).not.toBe('');
  const held = await auth.readRaw('verification', 'value');
  return held.some((value) => String(value).includes(id));
}

/** A person of neither domain who is a member of both organizations, linked at the first one's provider. */
async function linkOutsider(flow: Flow) {
  const { auth, connection, fixtures, organization } = flow;
  const { outsider, inviteOnly } = fixtures;
  for (const { id } of [organization, inviteOnly.organization]) {
    await auth.join({ organization: id, person: outsider.id, role: 'member' });
  }
  const own = await flow.addColleague();
  const browser = await auth.signInWithPassword(outsider);
  expect(await (await flow.finish(await flow.startLink(browser, connection), own))()).toBe(
    '/linked',
  );
  const { browser: confined, outcome } = await flow.signIn(connection, own);
  expect(outcome).toBe('/welcome');
  expect(await flow.readSignedIn(confined)).toBe(outsider.email);
  return { outsider, confined };
}

describeOnEachDialect('SSO through a SAML provider an admin registered', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test('[p10] a colleague signs in through the provider an admin registered by its metadata, its address or its text', async () => {
    const flow = await openFlow(dialect);
    const { adminBrowser, auth, domain, organization, realm } = flow;
    const metadataXml = await (await fetch(realm.samlMetadataUrl)).text();
    for (const given of [{ metadataUrl: realm.samlMetadataUrl }, { metadataXml }]) {
      const answer = await flow.askToRegister(adminBrowser, organization.id, { ...given, domain });
      expect(answer.status).toBe(201);
      const registered = (await answer.json()) as Record<'id' | 'entityId' | 'acsUrl', string>;
      const { id: connection, entityId, acsUrl, ...shown } = registered;
      const base = 'http://auth.example.test/api/auth/sso/saml2/sp';
      expect([entityId, acsUrl]).toEqual([
        `${base}/metadata?providerId=${connection}`,
        `${base}/acs/${connection}`,
      ]);
      expect(shown).toEqual({ domain, domainVerified: true });
      await realm.addSamlClient({ entityId, acsUrl });

      const colleague = await flow.addColleague();
      const { browser, outcome } = await flow.signIn(connection, colleague);
      expect(outcome).toBe('/welcome');
      const person = await flow.readPerson(colleague.email);
      expect(person?.emailVerified).toBe(true);
      expect(await flow.readSignedIn(browser)).toBe(colleague.email);
      expect(Object.values(await flow.readLinked(connection))).toEqual([person?.id ?? '']);
      const metadata = await (await auth.http.handle(new Request(entityId))).text();
      expect(metadata).toContain(acsUrl);
    }
  });

  test('[p10] an address outside the domains or of an account that is not linked is refused and writes nothing', async () => {
    const { realm, connection, fixtures, member, ...flow } = await openFlow(dialect);
    const before = [await flow.readAddresses(), await flow.readSessions()];
    const refused = [
      [`eve@${fixtures.inviteOnly.domain}`, 'sso-email-outside-domains'],
      [member.email, 'sso-account-not-linked'],
    ] as const;
    for (const [email, error] of refused) {
      const person = await realm.addPerson({ email });
      expect([email, (await flow.signIn(connection, person)).outcome]).toEqual([email, error]);
    }
    expect([await flow.readAddresses(), await flow.readSessions()]).toEqual(before);
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] a session has the connection it was made through, of SAML and by either callback of OIDC, and no other that is sent', async () => {
    const flow = await openFlow(dialect);
    const { adminBrowser, auth, connection, domain, organization } = flow;
    expect(await flow.readStamps()).toEqual([null]);
    const forged = { ssoConnection: 'forged' };
    const stranger = auth.openBrowser();
    const account = { email: 'eve@people.example', password: 'correct horse battery' };
    await stranger.send('POST', '/sign-up/email', { name: 'Eve', ...account, ...forged });
    const { token } = await auth.readMail(account.email);
    await stranger.ask('POST', '/verify-email', { token, password: account.password, ...forged });
    await stranger.send('POST', '/sign-in/email', { ...account, ...forged });
    await stranger.send('POST', '/update-user', { name: 'Eve 2', ...forged });
    await stranger.send('POST', '/update-session', forged);
    // Neither the sign-up nor the verification gives a session; the sign-in after them gives one.
    expect(await flow.readStamps()).toEqual([null, null]);

    const { browser, page } = await flow.startSignIn(connection, forged);
    expect(await (await flow.finish({ browser, page }, await flow.addColleague()))()).toBe(
      '/welcome',
    );
    const stamps = [connection];
    const oidc = await flow.register(adminBrowser, organization.id, domain);
    for (const leaveOut of ['', `/${oidc}`]) {
      const start = await flow.startSignIn(oidc, forged);
      const back = await flow.realm.signIn(start.page, await flow.addColleague());
      const address = new URL(back.url);
      address.pathname = address.pathname.replace(leaveOut, '');
      const end = await flow.arrive(start.browser, new Request(address.href));
      expect(end.outcome).toBe('/welcome');
      stamps.push(oidc);
    }
    const stamped = (await flow.readStamps()).filter((stamp) => stamp !== null);
    expect(stamped.sort()).toEqual(stamps.sort());
  });

  test('[p10] a link intent links by the response to its own AuthnRequest, and by no other', async () => {
    const flow = await openFlow(dialect);
    const { auth, connection, member } = flow;
    const browser = await auth.signInWithPassword(member);
    const pending = await flow.startLink(browser, connection);
    const [intent] = await flow.readIntents();

    // Others sign in meanwhile, one of them with the intent on an AuthnRequest it does not name.
    const third = await flow.addColleague();
    expect((await flow.signIn(connection, third)).outcome).toBe('/welcome');
    const thirdPerson = await flow.readPerson(third.email);
    const linkedThen = await flow.readLinked(connection);
    expect(Object.values(linkedThen)).toEqual([thirdPerson?.id ?? '']);
    const carried = { connection, intent: String(intent) };
    const other = await flow.startWithIntent(browser.openTab(), carried);
    const own = await flow.addColleague();
    expect(await (await flow.finish(other, own))()).toBe('sso-link-intent-ended');
    expect(await flow.readLinked(connection)).toEqual(linkedThen);
    expect(await flow.readIntents()).toEqual([intent]);

    expect(await isAwaited(flow, pending.page)).toBe(true);
    expect(await (await flow.finish(pending, own))()).toBe('/linked');
    expect(await isAwaited(flow, pending.page)).toBe(false);
    expect(Object.values(await flow.readLinked(connection)).sort()).toEqual(
      [thirdPerson?.id ?? '', member.id].sort(),
    );
    expect(await flow.readIntents()).toEqual([]);
    const again = await flow.signIn(connection, own);
    expect([again.outcome, await flow.readSignedIn(again.browser)]).toEqual([
      '/welcome',
      member.email,
    ]);
  });

  test("[p10] a response to a link, brought by any browser but that of the intent's session, links nothing and signs nobody in", async () => {
    const flow = await openFlow(dialect);
    const { auth, connection, member, owner } = flow;
    const own = await flow.addColleague();
    const sameBrowser = await auth.signInWithPassword(member);
    const browsers = [
      ["another person's", await auth.signInWithPassword(owner), owner.email],
      ['one where nobody is signed in', auth.openBrowser(), undefined],
      [
        'the one that left, where another person signed in since',
        await auth.signInWithPassword(owner, sameBrowser.openTab()),
        owner.email,
      ],
      ['another one of its person', await auth.signInWithPassword(member), member.email],
    ] as const;
    const before = [await flow.readAddresses(), await flow.readSessions()];
    for (const [whose, browser, signedIn] of browsers) {
      const { page } = await flow.startLink(sameBrowser, connection);
      const intents = await flow.readIntents();
      const finish = await flow.finish({ browser, page }, own);
      expect([whose, await finish()]).toEqual([whose, 'sso-link-intent-ended']);
      expect([whose, await flow.readSignedIn(browser)]).toEqual([whose, signedIn]);
      expect([await flow.readAddresses(), await flow.readSessions()]).toEqual(before);
      // It was judged before the plugin spent the AuthnRequest.
      expect([whose, await isAwaited(flow, page)]).toEqual([whose, true]);
      expect(await flow.readIntents()).toEqual(intents);
    }
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] a link that expired, whose person left or whose intent is gone links and signs in nobody', async () => {
    const flow = await openFlow(dialect);
    const { auth, connection, member, organization } = flow;
    const own = await flow.addColleague();
    const { adapter } = await auth.auth.$context;
    const key = { organization: organization.id, person: member.id };
    const changes = {
      expired: () => flow.expireIntents(),
      gone: () => adapter.deleteMany({ model: 'link_intent', where: [] }),
      left: () => auth.store.memberships.remove(key),
    };
    const browser = await auth.signInWithPassword(member);
    for (const [what, change] of Object.entries(changes)) {
      const finish = await flow.finish(await flow.startLink(browser, connection), own);
      await change();
      const before = [await flow.readAddresses(), await flow.readSessions()];
      expect([what, await finish()]).toEqual([what, 'sso-link-intent-ended']);
      expect([await flow.readAddresses(), await flow.readSessions()]).toEqual(before);
    }
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] an intent made without a session links only in the browser it left from', async () => {
    const flow = await openFlow(dialect);
    const { auth, connection, member } = flow;
    const own = await flow.addColleague();
    const leaving = await auth.signInWithPassword(member);
    const start = async () => {
      const { page } = await flow.startLink(leaving, connection);
      await flow.detachIntents();
      return page;
    };
    const elsewhere = auth.openBrowser();
    // This one left for the provider too, but by another sign-in, whose cookie it has.
    const left = await flow.startSignIn(connection);
    for (const browser of [elsewhere, left.browser]) {
      const finish = await flow.finish({ browser, page: await start() }, own);
      expect(await finish()).toBe('sso-link-intent-ended');
      expect(await flow.readSignedIn(browser)).toBeUndefined();
    }
    expect(await flow.readLinked(connection)).toEqual({});

    const page = await start();
    await leaving.send('POST', '/sign-out');
    expect(await (await flow.finish({ browser: leaving, page }, own))()).toBe('/linked');
    expect(await flow.readSignedIn(leaving)).toBe(member.email);
    expect(Object.values(await flow.readLinked(connection))).toEqual([member.id]);
  });

  test('[p10] a session made by one organization changes no account outside its domain and takes no self grant elsewhere', async () => {
    const flow = await openFlow(dialect);
    const { auth, connection, fixtures, organization } = flow;
    const { outsider, confined } = await linkOutsider(flow);
    const other = await flow.registerSaml(
      await auth.signInWithPassword(fixtures.inviteOnly.admin),
      fixtures.inviteOnly.organization.id,
      fixtures.inviteOnly.domain,
    );
    const read = async () => [
      await auth.readRaw('user', 'name'),
      await auth.readRaw('account', 'password'),
      await auth.readRaw('account', 'accountId'),
      await auth.readRaw('link_intent', 'id'),
    ];
    const before = await read();
    const pages = { callbackUrl: '/linked', errorUrl: '/refused' };
    const asked = [
      [
        '/api/auth/change-password',
        { currentPassword: await auth.readPassword(outsider), newPassword: 'b'.repeat(32) },
      ],
      ['/api/auth/update-user', { name: 'Eve' }],
      ['/api/auth/link-social', { provider: 'google', callbackURL: '/linked' }],
      [`/sso-connections/${other}/links`, pages],
      [`/sso-connections/${connection}/links`, pages],
    ] as const;
    for (const [path, body] of asked) {
      const answer = await confined.ask('POST', path, body);
      expect([path, answer.status]).toEqual([path, 403]);
      expect(await answer.json()).toEqual({
        error: 'sso-session-confined',
        error_description: expect.stringContaining('sign in another way') as string,
      });
    }
    expect(await read()).toEqual(before);

    const free = await auth.signInWithPassword(outsider);
    expect((await free.send('POST', '/update-user', { name: 'Grace' })).status).toBe(200);
    expect((await auth.store.people.byId(outsider.id))?.name).toBe('Grace');
    expect((await flow.askToLink(free, other)).status).toBe(200);

    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { selfGrantRefusal } = await import('@puni-monorepo/user-platform-identity');
    const refusalIn = async (browser: typeof free, inOrganization: string) => {
      const session = (await (await browser.send('GET', '/get-session')).json()) as {
        readonly session: { readonly id: string };
      };
      const asking = { session: session.session.id, organization: inOrganization };
      return (await selfGrantRefusal(auth, asking))?.error;
    };
    const elsewhere = fixtures.inviteOnly.organization.id;
    expect([
      await refusalIn(confined, organization.id),
      await refusalIn(confined, elsewhere),
      await refusalIn(free, elsewhere),
    ]).toEqual([undefined, 'sso-session-confined', undefined]);
  });

  test("[p10] a person whose address is at the organization's domain changes their account from its session", async () => {
    const flow = await openFlow(dialect);
    const colleague = await flow.addColleague();
    const { browser } = await flow.signIn(flow.connection, colleague);
    expect((await browser.send('POST', '/update-user', { name: 'Grace' })).status).toBe(200);
    expect((await flow.readPerson(colleague.email))?.name).toBe('Grace');
  });

  test('[p10] what another site posts comes back as an inert form, and nothing of it is judged yet', async () => {
    trustOrigin('http://fe.example.test');
    const { auth, connection, ...flow } = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readFormPage } = await import('./form-page.test-host');
    const acsUrl = `http://auth.example.test/api/auth/sso/saml2/sp/acs/${connection}`;
    const posted = {
      SAMLResponse: `"><script>alert('1')</script><b id='x'>&amp;&#39;\r\n</form>`,
      RelayState: `'"/><img src=x onerror="alert(2)"></body>&quot;`,
    };
    const browser = auth.openBrowser();
    for (const from of ['http://elsewhere.example', 'null']) {
      const more = { ...posted, extra: '<i>3</i>' };
      const answer = await browser.post(acsUrl, new URLSearchParams(more), { from });
      expect([answer.status, answer.headers.get('cache-control')]).toEqual([200, 'no-store']);
      expect(answer.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(answer.headers.getSetCookie()).toEqual([]);
      const page = await readFormPage(answer);
      expect(page.elements).toEqual(
        ['html', 'head', 'meta', 'title', 'body', 'form', 'input', 'input', 'button'].concat(
          'script',
        ),
      );
      expect(page.inputs.map(({ type, name }) => [type, name])).toEqual([
        ['hidden', 'SAMLResponse'],
        ['hidden', 'RelayState'],
      ]);
      expect(Object.fromEntries(page.fields)).toEqual(posted);
      expect(page.action).toBe(acsUrl);
      expect(Object.fromEntries(page.policy)).toEqual({
        'default-src': ["'none'"],
        'script-src': [`'sha256-${createHash('sha256').update(page.script).digest('base64')}'`],
        'form-action': ['http://auth.example.test', 'http://fe.example.test'],
        'base-uri': ["'none'"],
        'frame-ancestors': ["'none'"],
      });
    }
    expect(await flow.readSessions()).toHaveLength(1);
  });

  test('[p10] the browser goes by that page to a callback at another origin auth trusts, and to no other', async () => {
    trustOrigin('http://fe.example.test');
    const flow = await openFlow(dialect);
    const { auth, connection, member } = flow;
    // In a test process better-auth compares no address with those it trusts until told to.
    (await auth.auth.$context).skipOriginCheck = false;
    const own = await flow.addColleague();
    const address = 'http://fe.example.test/arrived';
    const start = await flow.startSignIn(connection, { callbackURL: address });
    const signIn = await flow.arrive(start.browser, await flow.realm.signIn(start.page, own));
    expect(signIn.address).toBe(address);
    expect(await flow.readSignedIn(start.browser)).toBe(own.email);

    const browser = await auth.signInWithPassword(member);
    const link = await flow.startLink(browser, connection, address);
    const identity = await flow.addColleague();
    const linked = await flow.arrive(browser, await flow.realm.signIn(link.page, identity));
    expect(linked.address).toBe(address);
    expect(Object.values(await flow.readLinked(connection))).toContain(member.id);

    const elsewhere = { callbackURL: 'http://elsewhere.example/arrived' };
    await rejects(flow.startSignIn(connection, elsewhere), { message: 'no sign-in page: 403' });
  });

  test('[p10] unlinking the identity a member signed in with ends the sessions it made, and not the one their password made', async () => {
    const { auth, realm, connection, member, ...flow } = await openFlow(dialect);
    const own = await realm.addPerson({ email: member.email });
    const linking = await auth.signInWithPassword(member);
    expect(await (await flow.finish(await flow.startLink(linking, connection), own))()).toBe(
      '/linked',
    );
    const { browser: bySso, outcome } = await flow.signIn(connection, own);
    expect(outcome).toBe('/welcome');
    expect(await flow.readSignedIn(bySso)).toBe(member.email);
    const byPassword = await auth.signInWithPassword(member);

    expect(await flow.unlinkIdentity(byPassword, connection)).toBe(200);
    expect(await flow.readSignedIn(bySso)).toBeUndefined();
    expect(await flow.readSignedIn(byPassword)).toBe(member.email);
    expect(await flow.readLinked(connection)).toEqual({});
  });
});
