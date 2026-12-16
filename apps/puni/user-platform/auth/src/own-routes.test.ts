import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createAuthEndpoint, getEndpoints } from 'better-auth/api';

const protocol = 'the identity provider or its browser redirect calls it, bound by its own state';
const scim = "SCIM's protocol: the bearer token of one connection names the organization";
const ownSession = 'reads or ends only sessions of the person signed in';
const ownClient = 'acts on an OAuth client the person signed in made, which no organization owns';
const ownConsent = 'acts on a consent the person signed in gave';
const invitation = 'an invited person has no grant in the organization before they join it';

/** Each answers 404 by HTTP. */
const disabled = [
  'POST /reset-password',
  'POST /verify-password',
  'GET /verify-email',
  'POST /change-email',
  'POST /update-session',
  'POST /delete-user',
  'GET /delete-user/callback',
  'POST /refresh-token',
  'POST /get-access-token',
  'GET /account-info',
  'POST /unlink-account',
  'POST /organization/create',
  'POST /organization/delete',
  'POST /organization/set-active',
  'POST /organization/accept-invitation',
  'POST /organization/remove-member',
  'POST /organization/update-member-role',
  'POST /organization/leave',
  'POST /sso/register',
  'POST /sso/update-provider',
  'POST /sso/delete-provider',
  'POST /sign-in/sso',
  'POST /sso/request-domain-verification',
  'POST /sso/verify-domain',
  'POST /passkey/verify-registration',
  'POST /passkey/delete-passkey',
  'POST /oauth2/token',
  'POST /oauth2/introspect',
  'POST /oauth2/revoke',
  'GET /oauth2/userinfo',
  'POST /oauth2/userinfo',
  'POST /oauth2/update-consent',
  'GET /token',
  'POST /device/token',
  'POST /device/approve',
  'POST /device/deny',
] as const;

/** A session that another organization's identity provider made changes nothing here. */
const accountChanges = [
  'POST /change-password',
  'POST /update-user',
  'POST /link-social',
  'GET /passkey/generate-register-options',
  'POST /passkey/update-passkey',
] as const;

const organizationScoped = [
  'POST /organization/update',
  'GET /organization/get-organization',
  'GET /organization/get-full-organization',
  'POST /organization/invite-member',
  'POST /organization/cancel-invitation',
  'GET /organization/list-invitations',
  'GET /organization/get-active-member',
  'GET /organization/list-members',
  'GET /organization/get-active-member-role',
  'POST /organization/has-permission',
  'GET /sso/providers',
  'GET /sso/get-provider',
] as const;

/** The mounted routes that are neither disabled nor guarded, each with its reason. */
const exemptions: Readonly<Record<string, string>> = {
  'POST /sign-in/social': 'starts a sign-in',
  'POST /sign-in/email': 'is a sign-in',
  'POST /sign-up/email': 'makes an account, so there is none to guard',
  'GET /callback/:id': protocol,
  'POST /callback/:id': protocol,
  'POST /sign-out': ownSession,
  'GET /get-session': ownSession,
  'POST /get-session': ownSession,
  'GET /list-sessions': ownSession,
  'POST /revoke-session': ownSession,
  'POST /revoke-sessions': ownSession,
  'POST /revoke-other-sessions': ownSession,
  'GET /list-accounts': 'reads only the accounts of the person signed in',
  'POST /request-password-reset': 'only mails a link to the address of the account',
  'GET /reset-password/:token': 'only redirects with the mailed token, which it does not spend',
  'POST /send-verification-email': 'only mails a link to the address of the account',
  'GET /ok': 'answers the same to everyone',
  'GET /error': 'answers the same to everyone',
  'GET /passkey/generate-authenticate-options': 'starts a sign-in',
  'POST /passkey/verify-authentication': 'is a sign-in',
  'GET /passkey/list-user-passkeys': 'reads only the passkeys of the person signed in',
  'POST /organization/check-slug': 'is asked by someone about to make an organization',
  'GET /organization/list': 'is how a person finds the organizations to select one of',
  'GET /organization/get-invitation': invitation,
  'POST /organization/reject-invitation': invitation,
  'GET /organization/list-user-invitations': invitation,
  'GET /sso/callback': protocol,
  'GET /sso/callback/:providerId': protocol,
  'GET /sso/saml2/sp/acs/:providerId': protocol,
  'POST /sso/saml2/sp/acs/:providerId': protocol,
  'GET /sso/saml2/sp/slo/:providerId': protocol,
  'POST /sso/saml2/sp/slo/:providerId': protocol,
  'GET /sso/saml2/sp/metadata': 'is what an identity provider reads to trust auth',
  'POST /sso/saml2/logout/:providerId': ownSession,
  'POST /scim/v2/Users': scim,
  'GET /scim/v2/Users': scim,
  'DELETE /scim/v2/Users/:userId': scim,
  'GET /scim/v2/Users/:userId': scim,
  'PATCH /scim/v2/Users/:userId': scim,
  'PUT /scim/v2/Users/:userId': scim,
  'POST /scim/v2/Groups': scim,
  'GET /scim/v2/Groups': scim,
  'DELETE /scim/v2/Groups/:groupId': scim,
  'GET /scim/v2/Groups/:groupId': scim,
  'PATCH /scim/v2/Groups/:groupId': scim,
  'PUT /scim/v2/Groups/:groupId': scim,
  'GET /scim/v2/ServiceProviderConfig': scim,
  'GET /scim/v2/ResourceTypes': scim,
  'GET /scim/v2/ResourceTypes/:resourceTypeId': scim,
  'GET /scim/v2/Schemas': scim,
  'GET /scim/v2/Schemas/:schemaId': scim,
  'GET /oauth2/authorize': 'starts a delegation, whose organization its consent page asks for',
  'POST /oauth2/authorize': 'starts a delegation, whose organization its consent page asks for',
  'POST /oauth2/consent': 'answers the signed request of the authorize page',
  'POST /oauth2/continue': 'answers the signed request of the authorize page',
  'POST /oauth2/register': 'a client registers itself, for no person and no organization',
  'GET /oauth2/public-client': 'reads what the consent page shows of a client',
  'POST /oauth2/public-client-prelogin': 'reads what the sign-in page shows of a client',
  'POST /oauth2/create-client': ownClient,
  'GET /oauth2/get-client': ownClient,
  'GET /oauth2/get-clients': ownClient,
  'POST /oauth2/update-client': ownClient,
  'POST /oauth2/delete-client': ownClient,
  'POST /oauth2/client/rotate-secret': ownClient,
  'POST /oauth2/client/rotate-keys': ownClient,
  'GET /oauth2/get-consent': ownConsent,
  'GET /oauth2/get-consents': ownConsent,
  'POST /oauth2/delete-consent': ownConsent,
  'GET /oauth2/end-session': ownSession,
  'POST /oauth2/end-session': ownSession,
  'POST /oauth2/end-session/confirm': ownSession,
  'GET /jwks': 'holds only public keys',
  'GET /device': 'shows a device request to the person who types its code',
  'POST /device/code': 'a device starts a request, which a person then decides on',
  'POST /oauth/token': "a client redeems what was granted to it, by oauth-provider's client check",
  'POST /oauth/introspect':
    "a resource server's client, proved by private_key_jwt, asks about a token of its own audience",
  'POST /oauth/revoke':
    "a client hands back a refresh token of its own, by oauth-provider's client check; another's changes nothing",
  'POST /events': "the gateway's client, proved by private_key_jwt, reads the event feed",
  'POST /events/topic': "the gateway's client, proved by private_key_jwt, reads the event feed",
  'POST /gateway/commands':
    "the gateway's client, proved by private_key_jwt, forwards a command decided as the person its token names",
};

/** The routes auth serves itself, whose guards are their own. */
const ownClasses = {
  accountChanges: [
    'POST /sso-connections/:connection/links',
    'POST /organizations/:organization/link-prompt/links',
    'POST /reauthentication',
    'POST /passkeys',
    'DELETE /passkeys/:passkey',
    'DELETE /linked-methods/:method',
  ],
  /** Asks the origin and the session; reads only what is its person's own. */
  ownReads: ['GET /link-prompts', 'GET /consent-options', 'GET /delegations'],
  /** Asks the origin and the session; the organization it makes has no grant yet. */
  creations: ['POST /organizations'],
  /** Each asks the origin, the session, and the membership or live self grant of its person there. */
  organizationScoped: [
    'POST /organizations/:organization/sso-connections',
    'PATCH /organizations/:organization/sso-connections/:connection',
    'DELETE /organizations/:organization/sso-connections/:connection',
    'GET /organizations/:organization/sso-connections/:connection/certificates',
    'PUT /organizations/:organization/domains/:domain/discovery-connection',
    'PUT /organizations/:organization/sso-connections/:connection/scim-pairing',
    'POST /organizations/:organization/scim-connections',
    'GET /organizations/:organization/scim-connections',
    'POST /organizations/:organization/scim-connections/:connection/rotation',
    'DELETE /organizations/:organization/scim-connections/:connection',
    'POST /organizations/:organization/domains',
    'POST /organizations/:organization/domains/:domain/verification',
    'PUT /organizations/:organization/domains/:domain/join-policy',
    'GET /organizations/:organization/join-requests',
    'GET /organizations/:organization/session-policy',
    'PUT /organizations/:organization/session-policy',
    'GET /organizations/:organization/activity-log',
    'GET /organizations/:organization/delegations',
    'POST /organizations/:organization/delegations/:delegation/revocation',
    'POST /organizations/:organization/join-requests/:request/approval',
    'POST /organizations/:organization/join-requests/:request/refusal',
    'POST /organizations/:organization/selection',
    'POST /organizations/:organization/consent-choices',
    'PUT /organizations/:organization/dcr-setting',
    'GET /organizations/:organization/rollout',
    'PUT /organizations/:organization/rollout',
    'PUT /organizations/:organization/rollout/grace-date',
    'POST /organizations/:organization/link-prompt/postponement',
    'POST /organizations/:organization/enforcement',
    'DELETE /organizations/:organization/enforcement',
    // The owner's membership, and the mailed token, which names the session it was sent for.
    'POST /organizations/:organization/recovery/confirmation',
    'PATCH /organizations/:organization/members/:person',
    'DELETE /organizations/:organization/members/:person',
    'POST /organizations/:organization/leave',
    'DELETE /organizations/:organization',
  ],
  /**
   * Each asks the origin and the session; the user code names the request. An approval asks the
   * membership in the organization its targets name, and re-authentication.
   */
  deviceRequests: [
    'GET /device-requests/:userCode',
    'POST /device-requests/:userCode/approval',
    'POST /device-requests/:userCode/denial',
  ],
  /** Each asks the origin and the session; the invitation names the person it is for. */
  invitations: ['POST /organizations/:organization/invitations/:invitation/acceptance'],
  /** Asks the origin and the session; the join policy at the person's verified address decides. */
  joinRequests: ['POST /organizations/:organization/join-requests'],
  exemptions: [
    // Starts a sign-in through a connection named by its id, as better-auth's disabled route did.
    'POST /sso-connections/:connection/sign-ins',
    // Answers by the domain alone, the same for everyone at it.
    'POST /home-realm',
    // Sign-ins: each asks the origin and proves the account itself, by its password or provider.
    'POST /link-only-sign-ins/password',
    'POST /link-only-sign-ins/providers',
    // An owner's passkey sign-in for a recovery, which asks the origin and the owner's membership.
    'POST /organizations/:organization/recovery',
    // A provider's browser redirect, bound by the state and the cookie its start set.
    'GET /link-only-sign-ins/providers/:provider/callback',
    // Read nothing of anybody.
    'GET /health',
    'GET /ready',
    'GET /.well-known/oauth-authorization-server',
    // Hands the request to better-auth, whose routes are the ones above.
    'ALL /api/auth/*',
    // Take back a mailed token, which proves the address; each guards what it ends itself.
    'POST /verify-email',
    'POST /reset-password',
  ],
} as const;

type Classes = Readonly<Record<string, readonly string[]>>;

const classes: Classes = {
  disabled,
  accountChanges,
  organizationScoped,
  exemptions: Object.keys(exemptions),
};

type Send = (
  method: string,
  path: string,
  body?: Readonly<Record<string, unknown>>,
) => Promise<Response>;

/** Asks `route` with values of every name the account changes need, so that none is refused for its body. */
function ask(send: Send, route: string): Promise<Response> {
  const [method = '', path = ''] = route.split(' ');
  if (method === 'GET') return send(method, path);
  const body = {
    name: 'Eve',
    id: 'passkey-1',
    currentPassword: 'correct horse battery',
    newPassword: 'another horse battery',
    provider: 'google',
    providerId: 'google',
    accountId: 'account-1',
  };
  return send(method, path, body);
}

const pathOf = (route: string) => route.slice(route.indexOf(' ') + 1);
const pathsOf = (routes: readonly string[]) => [...new Set(routes.map(pathOf))].sort();
const sorted = (paths: readonly string[]): readonly string[] => [...paths].sort();

async function readLists() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { accountChangePaths } = await import('./account-changes');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { disabledPaths } = await import('./better-auth');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { organizationScopedPaths } = await import('./organization-scope');
  return { accountChangePaths, disabledPaths, organizationScopedPaths };
}

async function openRoutes() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth, readRoutes } = await import('./auth.test-host');
  return { ...(await openTestAuth()), readRoutes };
}

/** The routes that not exactly one class names, each with the classes that do. */
function findMisclassified(routes: readonly string[], classesOf: Classes = classes) {
  return routes.flatMap((route) => {
    const names = Object.keys(classesOf).filter((name) => classesOf[name]?.includes(route));
    return names.length === 1 ? [] : [[route, ...names]];
  });
}

/** Each mounted route of better-auth's `api` as its method and path. */
async function listMounted(api: Parameters<typeof readRoutesOf>[0]) {
  const routes = await readRoutesOf(api);
  return routes.flatMap(({ path, methods, isMounted }) =>
    isMounted ? methods.map((method) => `${method} ${path}`) : [],
  );
}

async function readRoutesOf(api: Readonly<Record<string, object>>) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readRoutes } = await import('./auth.test-host');
  return readRoutes(api);
}

/** The session of the browser becomes one that a connection, since removed, has made. */
async function stampSessions({ auth }: Awaited<ReturnType<typeof openRoutes>>) {
  const { adapter } = await auth.$context;
  const update = { ssoConnection: 'connection-1' };
  await adapter.updateMany({ model: 'session', where: [], update });
}

describe('[p10] the routes better-auth and its plugins mount', () => {
  test('are each disabled, guarded or exempt by method and path, and nothing else is listed', async () => {
    const { auth } = await openRoutes();
    const mounted = await listMounted(auth.api);
    expect(mounted).toContain('POST /sign-in/email');
    expect(findMisclassified(mounted)).toEqual([]);
    const listed = Object.values(classes).flat();
    expect(listed.filter((route) => !mounted.includes(route))).toEqual([]);
  });

  test('are in the class that auth guards them by', async () => {
    const { accountChangePaths, disabledPaths, organizationScopedPaths } = await readLists();
    // oauth-provider answers these two besides its endpoints, so they are no mounted routes.
    const documents = [
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
    ];
    expect(sorted(disabledPaths)).toEqual(sorted([...documents, ...pathsOf(disabled)]));
    expect(sorted(accountChangePaths)).toEqual(pathsOf(accountChanges));
    expect(sorted(organizationScopedPaths)).toEqual(pathsOf(organizationScoped));
  });

  test('a new one is found, and so is a new method at a path that is exempt', async () => {
    const { auth } = await openRoutes();
    const answer = () => Promise.resolve('x');
    const added = createAuthEndpoint('/added-later', { method: 'GET' }, answer);
    const second = createAuthEndpoint('/sign-in/email', { method: ['GET', 'PUT'] }, answer);
    const neverCalled = new Promise<never>(() => undefined);
    const { api } = getEndpoints(neverCalled, {
      ...auth.options,
      plugins: [...auth.options.plugins, { id: 'added', endpoints: { added, second } }],
    });
    expect(findMisclassified(await listMounted(api))).toEqual([
      ['GET /added-later'],
      ['GET /sign-in/email'],
      ['PUT /sign-in/email'],
    ]);
  });

  test('are all that HTTP reaches: what is for the server alone answers 404', async () => {
    const { auth, readRoutes, send } = await openRoutes();
    const internal = readRoutes(auth.api).filter(({ isMounted }) => !isMounted);
    expect(internal.length).toBeGreaterThan(0);
    for (const { path, methods } of internal) {
      for (const method of methods) {
        expect([method, path, (await send(method, path)).status]).toEqual([method, path, 404]);
      }
    }
    // A plugin may answer any path from onRequest, and no list of endpoints shows which: SCIM's
    // only checks requests of its own routes, oauth-provider's serves the two disabled documents.
    const answering = auth.options.plugins.filter((plugin) => 'onRequest' in plugin);
    expect(answering.map(({ id }) => id)).toEqual(['scim', 'oauth-provider']);
  });

  test('of an organization are refused by name, also to a signed-in person', async () => {
    const { send, signUp } = await openRoutes();
    await signUp('ada@people.example');
    for (const route of organizationScoped) {
      const answer = await ask(send, route);
      expect([route, answer.status]).toEqual([route, 403]);
      expect(await answer.json()).toMatchObject({ error: 'self-grant-required' });
    }
  });

  test('that change an account refuse a confined session by name and one that is missing, and change nothing', async () => {
    const routes = await openRoutes();
    const { send, signUp, readRaw, openBrowser } = routes;
    await signUp('ada@people.example');
    const answersOf = async (by: typeof send) => {
      const answers: unknown[] = [];
      for (const route of accountChanges) {
        const answer = await ask(by, route);
        const { error } = (await answer.json()) as { readonly error?: string };
        answers.push([route, answer.status, error]);
      }
      return answers;
    };
    const nobody = await answersOf(openBrowser().send);
    expect(nobody).toEqual(accountChanges.map((route) => [route, 401, undefined]));

    await stampSessions(routes);
    const confined = await answersOf(send);
    expect(confined).toEqual(accountChanges.map((route) => [route, 403, 'sso-session-confined']));
    expect(await readRaw('user', 'name')).toEqual(['Ada']);
    // The session itself is good, so the refusals are the guard's.
    const session = await send('GET', '/get-session');
    expect(await session.json()).toMatchObject({ user: { email: 'ada@people.example' } });
  });

  test("refuse a confined session a passkey on auth's own call of the disabled endpoint too", async () => {
    const routes = await openRoutes();
    const person = await routes.signUpVerified({ name: 'Ada', email: 'ada@people.example' });
    const password = await routes.readPassword(person);
    const answer = await routes.send('POST', '/sign-in/email', { email: person.email, password });
    const cookie = answer.headers
      .getSetCookie()
      .map((set) => set.split(';')[0])
      .join('; ');
    const headers = new Headers({ cookie, origin: 'http://auth.example.test' });
    const verify = () =>
      routes.auth.api.verifyPasskeyRegistration({ headers, body: { response: {} } });
    const isConfined = (failure: unknown) =>
      (failure as { readonly body?: { readonly error?: string } }).body?.error ===
      'sso-session-confined';
    await rejects(verify(), (failure) => !isConfined(failure));
    await stampSessions(routes);
    await rejects(verify(), isConfined);
  });
});

describe('[p10] the routes auth serves itself', () => {
  const listed = Object.values(ownClasses).flat();

  test('are each in one class by method and path, and nothing else is listed', async () => {
    const { http } = await openRoutes();
    const own = http.routes.map(({ method, path }) => `${method} ${path}`);
    expect(findMisclassified(own, ownClasses)).toEqual([]);
    expect(listed.filter((route) => !own.includes(route))).toEqual([]);
    const second = own.map((route) => route.replace('GET ', 'DELETE '));
    expect(findMisclassified(second, ownClasses)).toEqual([
      ['DELETE /health'],
      ['DELETE /ready'],
      ['DELETE /organizations/:organization/sso-connections/:connection/certificates'],
      ['DELETE /link-only-sign-ins/providers/:provider/callback'],
      ['DELETE /organizations/:organization/rollout'],
      ['DELETE /link-prompts'],
      ['DELETE /organizations/:organization/join-requests'],
      ['DELETE /organizations/:organization/scim-connections'],
      ['DELETE /organizations/:organization/session-policy'],
      ['DELETE /organizations/:organization/activity-log'],
      ['DELETE /delegations'],
      ['DELETE /organizations/:organization/delegations'],
      ['DELETE /device-requests/:userCode'],
      ['DELETE /consent-options'],
      ['DELETE /.well-known/oauth-authorization-server'],
    ]);
  });

  test('check the origin and the session themselves where they change something', async () => {
    const { http, openBrowser } = await openRoutes();
    const changing: readonly string[] = [
      ...ownClasses.accountChanges,
      ...ownClasses.ownReads,
      ...ownClasses.creations,
      ...ownClasses.organizationScoped,
      ...ownClasses.deviceRequests,
      ...ownClasses.invitations,
      ...ownClasses.joinRequests,
    ];
    expect(changing).toEqual(
      listed.filter((route) => !(ownClasses.exemptions as readonly string[]).includes(route)),
    );
    for (const route of changing) {
      const [method = '', path = ''] = route.split(' ');
      const address = `http://auth.example.test${path}`;
      const isRead = method === 'GET';
      const foreignHeaders = [
        {},
        { origin: 'http://elsewhere.example' },
        { 'sec-fetch-site': 'cross-site' },
        ...(isRead ? [] : [{ 'sec-fetch-site': 'same-origin' }]),
      ];
      for (const headers of foreignHeaders) {
        const foreign = await http.handle(new Request(address, { method, headers }));
        expect([route, headers, foreign.status]).toEqual([route, headers, 403]);
        expect(await foreign.json()).toMatchObject({ error: 'untrusted-origin' });
      }
      if (isRead) {
        // A browser sends no Origin header on a read of its own origin, only Sec-Fetch-Site.
        const headers = { 'sec-fetch-site': 'same-origin' };
        const own = await http.handle(new Request(address, { method, headers }));
        expect([route, own.status]).toEqual([route, 401]);
        expect(await own.json()).toMatchObject({ error: 'session-required' });
      }
      const nobody = await openBrowser().ask(method, path, {});
      expect([route, nobody.status]).toEqual([route, 401]);
      expect(await nobody.json()).toMatchObject({ error: 'session-required' });
    }
  });

  test('that change an account refuse a confined session by name', async () => {
    const routes = await openRoutes();
    await routes.signUp('ada@people.example');
    await stampSessions(routes);
    for (const route of ownClasses.accountChanges) {
      const [method = '', path = ''] = route.split(' ');
      const body = {
        callbackUrl: '/linked',
        errorUrl: '/refused',
        response: {},
        password: 'correct horse battery',
      };
      const answer = await routes.ask(method, path, body);
      expect([route, answer.status]).toEqual([route, 403]);
      expect(await answer.json()).toMatchObject({ error: 'sso-session-confined' });
    }
  });
});
