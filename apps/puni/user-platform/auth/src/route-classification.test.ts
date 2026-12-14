import { describe, expect, test } from 'bun:test';
import { createAuthEndpoint, getEndpoints } from 'better-auth/api';

const protocol = 'the identity provider or its browser redirect calls it, bound by its own state';
const scim = "SCIM's protocol: the bearer token of one connection names the organization";
const ownSession = 'reads or ends only sessions of the person signed in';
const ownClient = 'acts on an OAuth client the person signed in made, which no organization owns';
const ownConsent = 'acts on a consent the person signed in gave';
const invitation = 'an invited person has no grant in the organization before they join it';

/** The mounted routes that are neither disabled nor guarded, each with its reason. */
const exemptions: Readonly<Record<string, string>> = {
  '/sign-in/social': 'starts a sign-in',
  '/sign-in/email': 'is a sign-in',
  '/sign-in/sso': 'starts a sign-in',
  '/sign-up/email': 'makes an account, so there is none to guard',
  '/callback/:id': protocol,
  '/sign-out': ownSession,
  '/get-session': ownSession,
  '/list-sessions': ownSession,
  '/revoke-session': ownSession,
  '/revoke-sessions': ownSession,
  '/revoke-other-sessions': ownSession,
  '/list-accounts': 'reads only the accounts of the person signed in',
  '/request-password-reset': 'only mails a link to the address of the account',
  '/reset-password/:token': 'only redirects with the mailed token, which it does not spend',
  '/send-verification-email': 'only mails a link to the address of the account',
  '/ok': 'answers the same to everyone',
  '/error': 'answers the same to everyone',

  '/passkey/generate-authenticate-options': 'starts a sign-in',
  '/passkey/verify-authentication': 'is a sign-in',
  '/passkey/list-user-passkeys': 'reads only the passkeys of the person signed in',

  '/organization/create': 'makes the organization, so there is no grant for it yet',
  '/organization/check-slug': 'is asked by someone about to make an organization',
  '/organization/list': 'is how a person finds the organizations to select one of',
  '/organization/get-invitation': invitation,
  '/organization/accept-invitation': invitation,
  '/organization/reject-invitation': invitation,
  '/organization/list-user-invitations': invitation,

  '/sso/callback': protocol,
  '/sso/callback/:providerId': protocol,
  '/sso/saml2/sp/acs/:providerId': protocol,
  '/sso/saml2/sp/slo/:providerId': protocol,
  '/sso/saml2/sp/metadata': 'is what an identity provider reads to trust auth',
  '/sso/saml2/logout/:providerId': ownSession,

  '/scim/v2/Users': scim,
  '/scim/v2/Users/:userId': scim,
  '/scim/v2/Groups': scim,
  '/scim/v2/Groups/:groupId': scim,
  '/scim/v2/ServiceProviderConfig': scim,
  '/scim/v2/ResourceTypes': scim,
  '/scim/v2/ResourceTypes/:resourceTypeId': scim,
  '/scim/v2/Schemas': scim,
  '/scim/v2/Schemas/:schemaId': scim,

  '/oauth2/authorize': 'starts a delegation, whose organization its consent page asks for',
  '/oauth2/consent': 'answers the signed request of the authorize page',
  '/oauth2/continue': 'answers the signed request of the authorize page',
  '/oauth2/register': 'a client registers itself, for no person and no organization',
  '/oauth2/public-client': 'reads what the consent page shows of a client',
  '/oauth2/public-client-prelogin': 'reads what the sign-in page shows of a client',
  '/oauth2/create-client': ownClient,
  '/oauth2/get-client': ownClient,
  '/oauth2/get-clients': ownClient,
  '/oauth2/update-client': ownClient,
  '/oauth2/delete-client': ownClient,
  '/oauth2/client/rotate-secret': ownClient,
  '/oauth2/client/rotate-keys': ownClient,
  '/oauth2/get-consent': ownConsent,
  '/oauth2/get-consents': ownConsent,
  '/oauth2/delete-consent': ownConsent,
  '/oauth2/end-session': ownSession,
  '/oauth2/end-session/confirm': ownSession,
  '/jwks': 'holds only public keys',

  '/device': 'shows a device request to the person who types its code',
  '/device/code': 'a device starts a request, which a person then decides on',
  '/device/deny': 'refuses a device request, so it gives nothing',
};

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

/** The classes that name each of `paths`, where that is not exactly one. */
async function findMisclassified(paths: readonly string[]) {
  const classes = Object.entries({ ...(await readLists()), exemptions: Object.keys(exemptions) });
  return [...new Set(paths)].flatMap((path) => {
    const names = classes
      .filter(([, listed]) => listed.some((each) => each === path))
      .map(([name]) => name);
    return names.length === 1 ? [] : [[path, ...names]];
  });
}

describe('[p10] the routes better-auth and its plugins mount', () => {
  test('are each disabled, guarded or exempt, and nothing else is listed', async () => {
    const { auth, readRoutes } = await openRoutes();
    const routes = readRoutes(auth.api);
    const mounted = routes.filter(({ isMounted }) => isMounted).map(({ path }) => path);
    expect(mounted).toContain('/sign-in/email');
    expect(await findMisclassified(mounted)).toEqual([]);

    // The two documents oauth-provider answers besides its endpoints are no mounted routes.
    const lists = await readLists();
    const known = [...Object.values(lists).flat(), ...Object.keys(exemptions)];
    const unmounted = known.filter((path) => !mounted.includes(path));
    expect(unmounted).toEqual([
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
    ]);
  });

  test('one that no list names is found', async () => {
    const { auth, readRoutes } = await openRoutes();
    const added = createAuthEndpoint('/added-later', { method: 'GET' }, () => Promise.resolve('x'));
    const neverCalled = new Promise<never>(() => undefined);
    const { api } = getEndpoints(neverCalled, {
      ...auth.options,
      plugins: [...auth.options.plugins, { id: 'added', endpoints: { added } }],
    });
    const paths = readRoutes(api).flatMap(({ path, isMounted }) => (isMounted ? [path] : []));
    expect(await findMisclassified(paths)).toEqual([['/added-later']]);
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

  test.each([
    ['accountChangePaths', 'account-change-refused'],
    ['organizationScopedPaths', 'self-grant-required'],
  ] as const)('of %s are refused by name, also to a signed-in person', async (list, error) => {
    const { auth, readRoutes, send, signUp, readRaw } = await openRoutes();
    await signUp('ada@people.example');
    const paths: readonly string[] = (await readLists())[list];
    for (const { path, methods } of readRoutes(auth.api)) {
      if (!paths.includes(path)) continue;
      for (const method of methods) {
        const answer = await send(method, path, method === 'POST' ? { name: 'Eve' } : undefined);
        expect([method, path, answer.status]).toEqual([method, path, 403]);
        expect(await answer.json()).toMatchObject({ error });
      }
    }
    expect(await readRaw('user', 'name')).toEqual(['Ada']);
    // The session itself is good, so the refusals are the guard's.
    const session = await send('GET', '/get-session');
    expect(await session.json()).toMatchObject({ user: { email: 'ada@people.example' } });
  });
});
