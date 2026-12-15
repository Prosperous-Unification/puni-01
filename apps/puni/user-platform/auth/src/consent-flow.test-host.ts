import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { readRawRows } from '@puni-monorepo/user-platform-testing';
import { openTestAuth, type PuniTestBrowser } from './auth.test-host';

const authUrl = 'http://auth.example.test';
const resource = 'https://mcp.example.test/mcp';
const redirectUri = 'https://client.example.test/callback';

type Fields = Readonly<Record<string, string>>;

/** Where an answer of auth or oauth-provider sends the browser, by JSON or by its location. */
async function nextAddressOf(answer: Response): Promise<URL> {
  const location = answer.headers.get('location');
  if (location !== null) return new URL(location, authUrl);
  const body = (await answer.json()) as { readonly url?: unknown };
  if (typeof body.url !== 'string') throw new Error(`no address to go to: ${JSON.stringify(body)}`);
  return new URL(body.url, authUrl);
}

/**
 * Auth with a person, Ada, signed in and a member of org-a, and a client that registered itself by
 * RFC 7591. The resource and the client's link to it are fixture rows, since 060.8 registers them.
 */
export async function openConsentFlow(dialect: 'sqlite' | 'postgres') {
  const flow = await openTestAuth({ dialect });
  const { http, store } = flow;
  await flow.signUp('ada@people.example');
  const ada = await store.people.byEmail('ada@people.example');
  if (ada === undefined) throw new Error('the sign-up made no person');
  await store.organizations.add({ id: 'org-a', name: 'A', slug: 'a' });
  await store.memberships.add({ organization: 'org-a', person: ada.id, role: 'member' });
  const { adapter } = await flow.auth.$context;
  const now = new Date();
  await adapter.create({
    model: 'oauthResource',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: { identifier: resource, name: 'MCP', createdAt: now, updatedAt: now },
  });

  const registered = await http.handle(
    new Request(`${authUrl}/api/auth/oauth2/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Notes',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: 'mcp:read mcp:write',
      }),
    }),
  );
  if (!registered.ok) throw new Error(`the client was refused: ${await registered.text()}`);
  const { client_id: client } = (await registered.json()) as { readonly client_id: string };
  await adapter.create({
    model: 'oauthClientResource',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: { clientId: client, resourceId: resource, createdAt: now },
  });

  /** An authorize in `browser`, until oauth-provider sends it to the consent page. */
  const startAuthorize = async (browser: PuniTestBrowser = flow) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client,
      redirect_uri: redirectUri,
      scope: 'mcp:read',
      state: randomUUID(),
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource,
    });
    const page = await nextAddressOf(
      await browser.ask('GET', `/api/auth/oauth2/authorize?${query.toString()}`),
    );
    return { page, oauthQuery: page.search.slice(1), verifier };
  };

  /** The consent page's answer for org-a, and the address oauth-provider sends the browser on to. */
  const choose = async (
    browser: PuniTestBrowser,
    oauthQuery: string,
    choice: Readonly<Record<string, string>>,
  ) =>
    browser.ask('POST', '/organizations/org-a/consent-choices', {
      oauth_query: oauthQuery,
      ...choice,
    });

  const codeOf = async (answer: Response): Promise<string> => {
    if (!answer.ok) throw new Error(`the choice was refused: ${await answer.text()}`);
    const code = (await nextAddressOf(answer)).searchParams.get('code');
    if (code === null) throw new Error('oauth-provider gave no code');
    return code;
  };

  const askToken = (fields: Fields) =>
    http.handle(
      new Request(`${authUrl}/api/auth/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
      }),
    );

  const redeem = (code: string, verifier: string) =>
    askToken({
      grant_type: 'authorization_code',
      client_id: client,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });

  /** The claims of an access token auth issued, once its signature checks against auth's keys. */
  const claimsOf = async (token: string) => {
    const keys = (await (await flow.read('/api/auth/jwks')).json()) as Parameters<
      typeof createLocalJWKSet
    >[0];
    return (await jwtVerify(token, createLocalJWKSet(keys), { issuer: authUrl })).payload;
  };

  const readChoices = () =>
    readRawRows(store, 'consent_choice', [
      'id',
      'session',
      'requestDigest',
      'newAgentName',
      'state',
    ]);

  return {
    ...flow,
    ada,
    client,
    startAuthorize,
    choose,
    codeOf,
    redeem,
    claimsOf,
    readChoices,
    openConnections: (count: number) =>
      store.openConnections({ count, read: () => flow.read('/ready') }),
  };
}
