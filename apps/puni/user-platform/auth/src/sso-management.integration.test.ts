import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { expect, onTestFinished, setDefaultTimeout, spyOn, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;
const dayMs = 86_400_000;
/** How long the first request at a meeting waits for the others. */
const meetingMs = 300;
const origin = 'http://auth.example.test';

/** A signing certificate that openssl makes for `days`, in base64 without its PEM lines. */
function makeCertificate(days: number): string {
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days)];
  const names = ['-subj', '/CN=idp.example', '-keyout', '/dev/null'];
  const made = Bun.spawnSync(['openssl', ...request, ...names], { stderr: 'pipe' });
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`);
  return made.stdout.toString().replace(/-----[A-Z ]+-----|\s/gu, '');
}

/** The metadata of a SAML provider of the test's own, which signs by each of `certificates`. */
function metadataOf(certificates: readonly string[], entityId = 'https://saml.example.test/idp') {
  const keys = certificates.map(
    (certificate) =>
      `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`,
  );
  const binding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
  return `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${entityId}"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">${keys.join('')}<md:SingleSignOnService Binding="${binding}" Location="https://saml.example.test/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
}

/** Holds the first `count` that come until all of them have, or `meetingMs` is over. */
function createMeeting(count: number) {
  const { promise: all, resolve } = Promise.withResolvers<undefined>();
  let come = 0;
  return async () => {
    come += 1;
    if (come === count) resolve(undefined);
    if (come <= count) await Promise.race([all, Bun.sleep(meetingMs)]);
  };
}

/** Has each call of `method` of `repository` run `before` first, until the running test ends. */
function holdAt<Repository extends object>(
  repository: Repository,
  method: keyof Repository & string,
  before: () => Promise<void>,
): void {
  const original: unknown = repository[method];
  if (typeof original !== 'function') throw new Error(`${method} is no method`);
  const spy = spyOn(repository, method).mockImplementation((async (...given: unknown[]) => {
    await before();
    const answer: unknown = Reflect.apply(original, repository, given);
    return answer;
  }) as never);
  onTestFinished(() => {
    spy.mockRestore();
  });
}

interface Answered {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

async function readAnswer(asked: Promise<Response>): Promise<Answered> {
  const answer = await asked;
  const text = await answer.text();
  const body: unknown = text === '' ? undefined : JSON.parse(text);
  return { status: answer.status, body, text };
}

const errorOf = ({ body }: Answered) =>
  typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;

/** Auth with flow 1's rows, the realm and the test's own provider, and the automatic organization's admin. */
async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSsoFlow } = await import('./sso-flow.test-host');
  const flow = await openSsoFlow(dialect);
  const { automatic } = flow.fixtures;
  const adminBrowser = await flow.auth.signInWithPassword(automatic.admin);
  const { adapter } = await flow.auth.auth.$context;
  const pathOf = (connection: string) =>
    `/organizations/${automatic.organization.id}/sso-connections/${connection}`;
  const readProvider = (connection: string) =>
    adapter.findOne<Record<string, unknown>>({
      model: 'ssoProvider',
      where: [{ field: 'providerId', value: connection }],
    });
  return {
    ...flow,
    ...automatic,
    adminBrowser,
    adapter,
    /** Registers `request` as the admin at the organization. */
    registerAs: (request: Readonly<Record<string, unknown>>, browser = adminBrowser) =>
      readAnswer(flow.askToRegister(browser, automatic.organization.id, request)),
    change: (connection: string, body: Readonly<Record<string, unknown>>, by = adminBrowser) =>
      readAnswer(by.ask('PATCH', pathOf(connection), body)),
    remove: (connection: string, by = adminBrowser) =>
      readAnswer(by.ask('DELETE', pathOf(connection))),
    /** A connection to the test's own provider, at the organization's verified domain. */
    registerOwn: () => flow.registerOwn(adminBrowser, automatic.organization.id, automatic.domain),
    readProvider,
    readOidcConfig: async (connection: string) =>
      JSON.parse(String((await readProvider(connection))?.['oidcConfig'])) as Record<
        string,
        unknown
      >,
    /**
     * The organization's rollout row as enforced, and a recovery of the admin's password session,
     * which under enforcement admits it to the SSO settings as a sign-in through SSO would.
     */
    enforce: async () => {
      const organization = automatic.organization.id;
      await adapter.create({
        model: 'rollout',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { organization, state: 'enforced' },
      });
      const where = [{ field: 'userId', value: automatic.admin.id }];
      const [session] = await adapter.findMany<{ readonly id: string }>({
        model: 'session',
        where,
      });
      if (session === undefined) throw new Error('the admin has no session to recover in');
      const openedAt = new Date();
      const endsAt = new Date(openedAt.getTime() + 3_600_000);
      await adapter.create({
        model: 'recovery',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { organization, owner: automatic.admin.id, session: session.id, openedAt, endsAt },
      });
    },
    /** Links `subject` of `connection` to the member, as a sign-in through it does. */
    addLink: (connection: string, subject: string) =>
      adapter.create({
        model: 'account',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          providerId: connection,
          accountId: subject,
          userId: automatic.member.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      }),
    readCertificates: async (connection: string) =>
      (
        await adapter.findMany<{ fingerprint: string; notAfter: Date }>({
          model: 'idp_certificate',
          where: [{ field: 'connection', value: connection }],
        })
      )
        .map(({ notAfter }) => Math.round((notAfter.getTime() - Date.now()) / dayMs))
        .sort((one, other) => one - other),
    /** The actions of the organization's log rows about its connections, in order. */
    readActions: async () =>
      (await flow.auth.store.organizations.activityOf(automatic.organization.id))
        .map(({ action }) => action)
        .filter((action) => action.startsWith('sso-connection.')),
    openConnections: (count: number) =>
      flow.auth.store.openConnections({ count, read: () => flow.auth.read('/ready') }),
  };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

const registerSaml = async (flow: Flow, certificates: readonly string[]) => {
  const metadataXml = metadataOf(certificates);
  const answered = await flow.registerAs({ metadataXml, domain: flow.domain });
  if (answered.status !== 201) throw new Error(`no registration: ${answered.text}`);
  return (answered.body as { readonly id: string }).id;
};

describeOnEachDialect("auth's management of SSO connections", (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test('[p10] registration needs the organization, drops overrideUserInfo and IdP-initiated sign-in, refuses a back-channel logout and keeps the secret', async () => {
    const flow = await openFlow(dialect);
    const { provider, organization, domain } = flow;
    const client = { clientId: randomUUID(), clientSecret: `secret-${randomUUID()}` };
    const request = { ...client, domain, discoveryUrl: provider.discoveryUrl };
    const more = {
      overrideUserInfo: true,
      allowIdpInitiated: true,
      organizationId: 'another-organization',
      providerId: 'chosen-by-the-admin',
      id: 'chosen-by-the-admin',
    };

    const backChannel = await flow.registerAs({
      ...request,
      backchannel_logout_uri: 'https://idp.example.test/logout',
    });
    expect([backChannel.status, errorOf(backChannel)]).toEqual([400, 'invalid-request']);
    expect(backChannel.text).toContain('auth takes no back-channel logout');
    const http = await flow.registerAs({
      ...request,
      discoveryUrl: 'http://idp.elsewhere.example/.well-known/openid-configuration',
    });
    expect(http.text).toContain('the discovery URL must be an https URL');
    expect(await flow.auth.readRaw('ssoProvider', 'providerId')).toEqual([]);

    const answers = [
      await flow.registerAs({ ...request, ...more }),
      await flow.registerAs(request),
    ];
    const ids = answers.map(({ body }) => (body as { readonly id: string }).id);
    for (const { status, text } of answers) {
      expect(status).toBe(201);
      expect(text).not.toContain(client.clientSecret);
    }
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-/u);
    const [first = ''] = ids;
    expect(await flow.readProvider(first)).toMatchObject({ organizationId: organization.id });
    const config = await flow.readOidcConfig(first);
    expect(config['overrideUserInfo']).not.toBe(true);
    expect(config).not.toHaveProperty('allowIdpInitiated');
    expect(await flow.readActions()).toEqual([
      'sso-connection.register',
      'sso-connection.register',
    ]);

    const member = await flow.auth.signInWithPassword(flow.member);
    expect(errorOf(await flow.change(first, { clientSecret: 'x' }, member))).toBe('not-permitted');
  });

  test('[p10] an update keeps the links by a new secret, refuses a back-channel logout, and an issuer change drops every link', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    await flow.addLink(connection, 'subject-1');

    const secret = `secret-${randomUUID()}`;
    const kept = await flow.change(connection, { clientSecret: secret, overrideUserInfo: true });
    expect(kept.status).toBe(200);
    expect(kept.text).not.toContain(secret);
    expect(kept.body).toEqual({
      id: connection,
      domain: flow.domain,
      domainVerified: true,
      redirectUri: `${origin}/api/auth/sso/callback/${connection}`,
    });
    expect(await flow.readOidcConfig(connection)).toMatchObject({ clientSecret: secret });
    expect(Object.keys(await flow.readLinked(connection))).toEqual(['subject-1']);

    const backChannel = await flow.change(connection, { backChannelLogoutUri: 'https://x.test/' });
    expect([backChannel.status, errorOf(backChannel)]).toEqual([400, 'invalid-request']);

    const moved = await flow.change(connection, { discoveryUrl: flow.provider.otherDiscoveryUrl });
    expect(moved.status).toBe(200);
    expect(await flow.readLinked(connection)).toEqual({});
    const otherIssuer = flow.provider.otherDiscoveryUrl.replace(
      '/.well-known/openid-configuration',
      '',
    );
    expect(await flow.readProvider(connection)).toMatchObject({ issuer: otherIssuer });
    expect(await flow.readActions()).toEqual([
      'sso-connection.register',
      'sso-connection.update',
      'sso-connection.update',
    ]);
    const activity = await flow.auth.store.organizations.activityOf(flow.organization.id);
    expect(activity.at(-1)?.summary).toContain('unlinked 1 identities');
    expect(JSON.stringify(activity)).not.toContain(secret);
  });

  test('[p10] an issuer change keeps no endpoint of the old issuer, not even a UserInfo endpoint the new one lacks', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    const before = await flow.readOidcConfig(connection);
    expect(before['userInfoEndpoint']).toEqual(expect.stringMatching(/\/userinfo$/u));

    const { plainDiscoveryUrl } = flow.provider;
    const moved = await flow.change(connection, { discoveryUrl: plainDiscoveryUrl });
    expect(moved.status).toBe(200);
    const plainIssuer = plainDiscoveryUrl.replace('/.well-known/openid-configuration', '');
    const config = await flow.readOidcConfig(connection);
    expect(config).not.toHaveProperty('userInfoEndpoint');
    const addresses = Object.values(config).filter(
      (value): value is string => typeof value === 'string' && /^https?:/u.test(value),
    );
    expect(addresses.length).toBeGreaterThanOrEqual(4);
    expect(addresses.filter((address) => !address.startsWith(plainIssuer))).toEqual([]);
    expect(config).toMatchObject({
      issuer: plainIssuer,
      clientId: before['clientId'],
      clientSecret: before['clientSecret'],
      pkce: true,
    });
    expect(await flow.readProvider(connection)).toMatchObject({ issuer: plainIssuer });
  });

  test('[p10] of two moves at once, the connection is verified only where it ends, and only if that domain is', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    const away = `away-${randomUUID().slice(0, 8)}.example`;
    const elsewhere = `elsewhere-${randomUUID().slice(0, 8)}.example`;
    expect((await flow.change(connection, { domain: away })).body).toMatchObject({
      domainVerified: false,
    });
    await flow.openConnections(2);
    // The move back to the verified domain has committed and is about to mark the connection: the
    // other move runs to its end first. On SQLite, whose transactions run one after another, it waits.
    // The hold runs inside the move's transaction; the other move is sent from outside it.
    const outside = AsyncLocalStorage.snapshot();
    let other: Promise<Answered> | undefined;
    holdAt(flow.auth.ssoConnections, 'lock', async () => {
      if (other !== undefined) return;
      other = outside(() => flow.change(connection, { domain: elsewhere }));
      await (dialect === 'postgres' ? other : Promise.race([other, Bun.sleep(meetingMs)]));
    });
    const back = await flow.change(connection, { domain: flow.domain });
    const moved = await other;
    expect([back.status, moved?.status]).toEqual([200, 200]);
    expect(moved?.body).toMatchObject({ domain: elsewhere, domainVerified: false });
    expect(await flow.readProvider(connection)).toMatchObject({
      domain: elsewhere,
      domainVerified: false,
    });
  });

  test('[p10] the notAfter of each SAML signing certificate is stored, and an update takes a second one for rollover', async () => {
    const flow = await openFlow(dialect);
    const old = makeCertificate(14);
    const connection = await registerSaml(flow, [old]);
    expect(await flow.readCertificates(connection)).toEqual([14]);
    await flow.addLink(connection, 'subject-1');

    const rollover = await flow.change(connection, {
      metadataXml: metadataOf([old, makeCertificate(400)]),
    });
    expect(rollover.status).toBe(200);
    expect(rollover.body).toMatchObject({ id: connection, domainVerified: true });
    expect(rollover.text).toContain(`/sso/saml2/sp/acs/${connection}`);
    expect(await flow.readCertificates(connection)).toEqual([14, 400]);
    // A new certificate of the same provider names the same people.
    expect(Object.keys(await flow.readLinked(connection))).toEqual(['subject-1']);

    const unreadable = await flow.change(connection, { metadataXml: metadataOf(['AAAA']) });
    expect(unreadable.text).toContain('signing certificate 1 is no X.509 certificate');
    expect(await flow.readCertificates(connection)).toEqual([14, 400]);
    const mismatch = await flow.change(connection, { clientSecret: 'x' });
    expect(errorOf(mismatch)).toBe('sso-protocol-mismatch');
  });

  test("[p10] /sign-in/sso and /sso/delete-provider answer 404, and auth's routes start a sign-in by the connection's id and delete one", async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    for (const path of ['/sign-in/sso', '/sso/delete-provider']) {
      const answer = await flow.adminBrowser.send('POST', path, { providerId: connection });
      expect([path, answer.status]).toEqual([path, 404]);
    }
    const { page } = await flow.startSignIn(connection);
    expect(new URL(page).searchParams.get('client_id')).toBeTruthy();
    const foreign = await flow.adminBrowser.ask('POST', `/sso-connections/${connection}/sign-ins`, {
      callbackUrl: 'https://elsewhere.example/',
      errorUrl: '/refused',
    });
    expect(foreign.status).toBe(400);

    await flow.addLink(connection, 'subject-1');
    await flow.adapter.updateMany({
      model: 'organization_domain',
      where: [{ field: 'domain', value: flow.domain }],
      update: { discoveryConnection: connection },
    });
    const deleted = await flow.remove(connection);
    expect(deleted.status).toBe(204);
    expect(await flow.readProvider(connection)).toBeNull();
    expect(await flow.readLinked(connection)).toEqual({});
    expect(await flow.auth.readRaw('organization_domain', 'discoveryConnection')).not.toContain(
      connection,
    );
    expect((await flow.readActions()).at(-1)).toBe('sso-connection.delete');
    expect(errorOf(await flow.remove(connection))).toBe('sso-connection-not-found');
  });

  test("[p10] an owner or admin names a verified domain's connection for home realm discovery", async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    const path = `/organizations/${flow.organization.id}/domains/${flow.domain}/discovery-connection`;
    const named = await readAnswer(flow.adminBrowser.ask('PUT', path, { connection }));
    expect(named).toMatchObject({ status: 200, body: { domain: flow.domain, connection } });
    const claim = await flow.auth.store.domainClaims.byKey({
      organization: flow.organization.id,
      domain: flow.domain,
    });
    expect(claim?.discoveryConnection).toBe(connection);
    const member = await flow.auth.signInWithPassword(flow.member);
    const refused = await readAnswer(member.ask('PUT', path, { connection }));
    expect(errorOf(refused)).toBe('not-permitted');
  });

  test('[p10] a deletion frees one of the 10 connections a person may have registered', async () => {
    const flow = await openFlow(dialect);
    const connections: string[] = [];
    for (let made = 0; made < 10; made += 1) connections.push(await flow.registerOwn());
    const client = { clientId: randomUUID(), clientSecret: randomUUID() };
    const request = { ...client, domain: flow.domain, discoveryUrl: flow.provider.discoveryUrl };
    const eleventh = await flow.registerAs(request);
    expect(eleventh.status).toBeGreaterThanOrEqual(400);
    expect(await flow.auth.readRaw('ssoProvider', 'providerId')).toHaveLength(10);
    expect((await flow.remove(connections[0] ?? '')).status).toBe(204);
    expect((await flow.registerAs(request)).status).toBe(201);
  });

  test("[p10] of two deletions at once of an enforcing organization's last two connections, one is refused by name", async () => {
    const flow = await openFlow(dialect);
    const connections = [await flow.registerOwn(), await flow.registerOwn()];
    await flow.enforce();
    await flow.openConnections(2);
    const meet = createMeeting(2);
    holdAt(flow.auth.ssoConnections, 'idsOfOrganization', meet);
    const answers = await Promise.all(connections.map((connection) => flow.remove(connection)));
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
    expect(answers.map(errorOf).filter(Boolean)).toEqual(['last-sso-connection']);
    expect(await flow.auth.readRaw('ssoProvider', 'providerId')).toHaveLength(1);
    expect(await flow.readActions()).toEqual([
      'sso-connection.register',
      'sso-connection.register',
      'sso-connection.delete',
    ]);
  });

  test('[p10] a sign-in at the same time as an issuer change leaves no link to the old issuer', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    const { browser, page } = await flow.startSignIn(connection);
    const email = `eve-${randomUUID().slice(0, 8)}@${flow.domain}`;
    const back = flow.provider.signIn(page, { sub: 'subject-2', name: 'Eve', email });
    await flow.openConnections(2);
    // The sign-in holds the connection's row from before it resolves the person until it commits;
    // it waits there until the change has asked for the same row.
    const { promise: changeAsked, resolve: askChange } = Promise.withResolvers<undefined>();
    holdAt(flow.auth.ssoConnections, 'settingsOf', () => {
      askChange(undefined);
      return Promise.resolve();
    });
    holdAt(flow.auth.ssoConnections, 'byId', async () => {
      await changeAsked;
      await Bun.sleep(meetingMs);
    });
    const [signedIn, moved] = await Promise.all([
      browser.ask('GET', back),
      flow.change(connection, { discoveryUrl: flow.provider.otherDiscoveryUrl }),
    ]);
    expect(moved.status).toBe(200);
    expect(signedIn.status).toBe(302);
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] more updates at once than the pool has connections are all answered', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerOwn();
    const poolConnections = 10;
    await flow.openConnections(poolConnections);
    const answers = await Promise.all(
      Array.from({ length: poolConnections + 2 }, (_, index) =>
        flow.change(connection, { clientSecret: `secret-${String(index)}` }),
      ),
    );
    expect(answers.map(({ status }) => status)).toEqual(
      Array.from({ length: poolConnections + 2 }, () => 200),
    );
  });
});
