import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import type { GenericEndpointContext } from 'better-auth';
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniSafeFetchOptions } from '@puni-monorepo/user-platform-outbound';
import type { PuniClock } from '@puni-monorepo/user-platform-ports';
import { openTestAuth } from './auth.test-host';

const authUrl = 'http://auth.example.test';
const resource = 'https://mcp.example.test/mcp';
const redirectUri = 'https://client.example.test/callback';
const clientScopes = 'mcp:read mcp:write offline_access';

type Fields = Readonly<Record<string, string>>;

interface PuniTestClient {
  readonly client_id: string;
  readonly client_secret?: string;
}

/** A code's parts that a case may change, each as oauth-provider's authorize stores it. */
interface CodeChanges {
  readonly client?: string;
  readonly session?: string;
  readonly scope?: string;
  readonly expiresAt?: Date;
  readonly consentReference?: string;
  readonly resources?: readonly string[];
}

function challengeOf(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/**
 * Auth configured with the resource, and a person, Ada, signed in; her clients and the delegations
 * she consented to are fixture rows, and so are the codes of oauth-provider's authorize, written as
 * it writes them.
 */
export async function openTokenFlow(
  dialect: 'sqlite' | 'postgres',
  {
    outbound,
    clock,
    more,
  }: {
    readonly outbound?: PuniSafeFetchOptions;
    readonly clock?: PuniClock;
    readonly more?: Readonly<Record<string, string>>;
  } = {},
) {
  // Auth signs tokens only for a resource it is configured with.
  const configured = { PUNI_AUTH_RESOURCES: JSON.stringify({ [resource]: { claims: {} } }) };
  const flow = await openTestAuth({
    dialect,
    ...(outbound && { outbound }),
    ...(clock && { clock }),
    more: { ...configured, ...more },
  });
  const { auth, http, store } = flow;
  await flow.signUp('ada@people.example');
  const ada = await store.people.byEmail('ada@people.example');
  if (ada === undefined) throw new Error('the sign-up made no person');
  const context = await auth.$context;
  const oauthOptions = auth.options.plugins.find((plugin) => plugin.id === 'oauth-provider')
    ?.options as OAuthOptions<Scope[]>;
  // Its hash reads its options alone, so no request is needed.
  const provider = getOAuthProviderApi({ context } as GenericEndpointContext, oauthOptions);

  const registerClient = async (method: 'none' | 'client_secret_post' | 'client_secret_basic') => {
    const answer = await flow.send('POST', '/oauth2/create-client', {
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: method,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: clientScopes,
    });
    if (!answer.ok) throw new Error(`the client was refused: ${await answer.text()}`);
    return (await answer.json()) as PuniTestClient;
  };

  /** A session of Ada's that is a fixture row, which a case may delete. */
  const addSession = async () => {
    const id = randomUUID();
    const now = new Date();
    await context.adapter.create({
      model: 'session',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: {
        id,
        token: randomBytes(32).toString('base64url'),
        userId: ada.id,
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      },
      forceAllowId: true,
    });
    return id;
  };
  const session = await addSession();

  const addDelegation = async (
    client: PuniTestClient,
    changes: Partial<PuniGrant> = {},
  ): Promise<PuniGrant> => {
    const agent = `agent_${randomUUID()}`;
    await store.agents.add({
      id: agent,
      kind: 'ai_agent',
      name: 'Scribe',
      organization: 'org-a',
      owner: ada.id,
    });
    const grant: PuniGrant = {
      id: `grant_${randomUUID()}`,
      kind: 'delegation',
      organization: 'org-a',
      person: ada.id,
      session,
      agent,
      client: client.client_id,
      scopes: ['mcp:read'],
      targets: [],
      audience: resource,
      depth: 0,
      authorizedBy: 'consent',
      asThemself: false,
      consentReference: `consent_${randomUUID()}`,
      version: 1,
      expiresAt: new Date(Date.now() + 86_400_000),
      idleUntil: new Date(Date.now() + 86_400_000),
      state: 'active',
      ...changes,
    };
    await store.grants.add(grant);
    return grant;
  };

  /** A code of `grant` and the verifier that goes with it. */
  const writeCode = async (grant: PuniGrant, changes: CodeChanges = {}) => {
    const code = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const query = {
      response_type: 'code',
      client_id: changes.client ?? grant.client,
      redirect_uri: redirectUri,
      scope: changes.scope ?? 'mcp:read offline_access',
      state: randomUUID(),
      code_challenge: challengeOf(verifier),
      code_challenge_method: 'S256',
    };
    const now = Date.now();
    await context.internalAdapter.createVerificationValue({
      identifier: await provider.hashToken(code, 'authorization_code'),
      createdAt: new Date(now),
      updatedAt: new Date(now),
      expiresAt: changes.expiresAt ?? new Date(now + 600_000),
      value: JSON.stringify({
        type: 'authorization_code',
        query,
        userId: grant.person,
        sessionId: changes.session ?? session,
        referenceId: changes.consentReference ?? grant.consentReference,
        authTime: Math.floor(now / 1000),
        resource: changes.resources ?? [resource],
      }),
    });
    return { code, verifier, redirect_uri: redirectUri };
  };

  /** The fields that redeem `code` for `client`, without a secret. */
  const codeFields = (
    client: PuniTestClient,
    { code, verifier, redirect_uri }: Awaited<ReturnType<typeof writeCode>>,
  ): Fields => ({
    grant_type: 'authorization_code',
    client_id: client.client_id,
    code,
    code_verifier: verifier,
    redirect_uri,
  });

  /** Sends a form to auth's token endpoint as a client does, with no cookie and no origin. */
  const askToken = (fields: Fields, headers: Fields = {}) =>
    http.handle(
      new Request(`${authUrl}/api/auth/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(fields),
      }),
    );

  /** oauth-provider's own token endpoint, which HTTP no longer reaches, asked on the server. */
  const askPluginToken = ({ grant_type: grantType = '', ...fields }: Fields) =>
    auth.api.oauth2Token({
      body: { ...fields, grant_type: grantType },
      headers: new Headers(),
      asResponse: true,
    });

  /** The claims of `token` once its signature, issuer and audience check against auth's JWKS. */
  const verify = async (token: string) => {
    const jwks = (await (await flow.read('/api/auth/jwks')).json()) as Parameters<
      typeof createLocalJWKSet
    >[0];
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer: authUrl,
      audience: resource,
    });
    return { payload, header: decodeProtectedHeader(token) };
  };

  return {
    ...flow,
    ada,
    session,
    addSession,
    registerClient,
    addDelegation,
    writeCode,
    codeFields,
    askToken,
    askPluginToken,
    verify,
    endSession: (id: string) =>
      context.adapter.deleteMany({ model: 'session', where: [{ field: 'id', value: id }] }),
    openConnections: (count: number) =>
      store.openConnections({ count, read: () => flow.read('/ready') }),
  };
}
