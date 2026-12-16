import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { openTestStore, readRawRows } from '@puni-monorepo/user-platform-testing';
import { composeMcp } from './composition';
import { readMcpSettings } from './settings';

export { runOnEachDialect } from '@puni-monorepo/user-platform-testing';

const authEntry = join(import.meta.dir, '../../auth/src/main.ts');
const mcpEntry = join(import.meta.dir, 'main.ts');
/** Where an MCP client registered by RFC 7591 is sent back; the test reads the code off it. */
const redirectUri = 'https://notes-client.example.test/callback';
/** As auth's abuse guards name it, and as the fe's sign-up page sends it. */
const challengeHeader = 'x-challenge-token';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';

/** The SDK's `sessionId: string | undefined` fails exact optional types; forwarding needs no cast. */
function forwarding(transport: StreamableHTTPClientTransport): Transport {
  return {
    start: () => transport.start(),
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
    setProtocolVersion: (version) => {
      transport.setProtocolVersion(version);
    },
    set onclose(handler: () => void) {
      transport.onclose = handler;
    },
    set onerror(handler: (error: Error) => void) {
      transport.onerror = handler;
    },
    set onmessage(handler: NonNullable<Transport['onmessage']>) {
      transport.onmessage = handler;
    },
  };
}

function reservePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = Number(probe.url.port);
  void probe.stop(true);
  return port;
}

/** Runs `entry` with Bun on `settings` alone, until `stop`, once it says `name` listens. */
async function startEntry(name: string, entry: string, settings: Readonly<Record<string, string>>) {
  const child = Bun.spawn([process.execPath, entry], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let said = '';
  while (!said.includes(`${name}: listening on port `)) {
    const { done, value } = await reader.read();
    if (done) break;
    said += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  if (!said.includes(`${name}: listening on port `)) {
    await stop();
    throw new Error(`${name} did not start: it said ${JSON.stringify(said)}; its errors are above`);
  }
  return stop;
}

async function expectOk(answer: Response, what: string): Promise<Response> {
  if (!answer.ok)
    throw new Error(`${what} answered ${String(answer.status)}: ${await answer.text()}`);
  return answer;
}

/** A browser at auth's origin: it keeps the cookies auth sets and follows no redirect. */
function openBrowser(authUrl: string) {
  const cookies = new Map<string, string>();
  return {
    ask: async (
      method: string,
      address: string | URL,
      body?: object,
      headers: Readonly<Record<string, string>> = {},
    ) => {
      const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      const answer = await fetch(new URL(address, authUrl), {
        method,
        redirect: 'manual',
        headers: {
          origin: authUrl,
          ...(cookie !== '' && { cookie }),
          ...(body && { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      for (const set of answer.headers.getSetCookie()) {
        const { name, value } = Bun.Cookie.parse(set);
        cookies.set(name, value);
      }
      return answer;
    },
  };
}

/** An answer of the MCP endpoint, as the client's fetch saw it. */
interface PuniSeenAnswer {
  readonly status: number;
  readonly challenge: string | null;
}

/**
 * The MCP client's provider of OAuth state, kept in memory. It has no client until the SDK registers
 * one at the endpoint auth's RFC 8414 document names; it does not send the browser anywhere but
 * keeps the address for the test, which plays the person.
 */
function createClientProvider() {
  let tokens: OAuthTokens | undefined;
  let verifier = '';
  let authorizationUrl: URL | undefined;
  let information: OAuthClientInformationMixed | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadata: {
      client_name: 'Notes',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    clientInformation: () => information,
    saveClientInformation: (given) => {
      information = given;
    },
    tokens: () => tokens,
    saveTokens: (given) => {
      tokens = given;
    },
    redirectToAuthorization: (url) => {
      authorizationUrl = url;
    },
    saveCodeVerifier: (given) => {
      verifier = given;
    },
    codeVerifier: () => verifier,
  };
  return {
    provider,
    authorizationUrl: () => authorizationUrl,
    accessToken: () => tokens?.access_token ?? '',
  };
}

/** A signed DPoP proof by `key` for `method` at `address`, over `token` where one is given. */
async function signProof(
  key: Awaited<ReturnType<typeof createProofKey>>,
  { method, address, token }: { method: string; address: string; token?: string },
): Promise<string> {
  const ath = token && createHash('sha256').update(token).digest('base64url');
  return new SignJWT({ htm: method, htu: address, jti: randomUUID(), ...(ath && { ath }) })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

async function createProofKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const publicJwk = await exportJWK(publicKey);
  return { privateKey, publicJwk, thumbprint: await calculateJwkThumbprint(publicJwk) };
}

/**
 * Auth and the mcp app, each a process of its own entry file, over an empty migrated store of
 * `dialect`, and in this process a second resource of the same server code that is not on the
 * bearer-MCP list. Auth makes both resources' rows from its settings. A person, Ada, has signed up
 * and in, and is a member of org-a and org-b, of which Olu is the owner; the memberships are
 * fixture rows. Olu registers the servers' client, and auth starts again naming it as their
 * introspector, as an operator would; `close` ends it all.
 */
export async function openMcpFlow(dialect: 'sqlite' | 'postgres') {
  const directory = mkdtempSync(join(tmpdir(), 'puni-mcp-flow-'));
  const store = await openTestStore(dialect);
  const stops: (() => Promise<void> | void)[] = [
    () => store.close(),
    () => {
      rmSync(directory, { recursive: true, force: true });
    },
  ];
  const close = async () => {
    for (const stop of stops.reverse()) await stop();
  };
  try {
    const [authPort, mcpPort, dpopPort] = [reservePort(), reservePort(), reservePort()];
    const authUrl = `http://127.0.0.1:${String(authPort)}`;
    const mcpResource = `http://127.0.0.1:${String(mcpPort)}/mcp`;
    const dpopResource = `http://127.0.0.1:${String(dpopPort)}/mcp`;
    const outbox = join(directory, 'outbox');
    const challengeToken = randomBytes(32).toString('base64url');
    const { storeConfig } = store;
    const authSettings = {
      PUNI_AUTH_URL: authUrl,
      PUNI_AUTH_PORT: String(authPort),
      PUNI_AUTH_SECRET: randomBytes(32).toString('base64'),
      PUNI_AUTH_SCIM_HASH_SECRET: randomBytes(32).toString('base64'),
      PUNI_SECRET_AUTH__COLUMN_KEY__V1: randomBytes(32).toString('base64'),
      PUNI_AUTH_CHALLENGE_TOKEN: challengeToken,
      PUNI_EMAIL_OUTBOX: outbox,
      ...(storeConfig.dialect === 'postgres'
        ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
        : { PUNI_STORE_FILE: storeConfig.file }),
    };
    /** Starts auth with both resources, introspected by `introspectionClient` where one is named. */
    const startAuth = (introspectionClient?: string) => {
      const resource = { claims: {}, ...(introspectionClient && { introspectionClient }) };
      const resources = { [mcpResource]: resource, [dpopResource]: resource };
      return startEntry('auth', authEntry, {
        ...authSettings,
        PUNI_AUTH_RESOURCES: JSON.stringify(resources),
      });
    };
    const stopFirstAuth = await startAuth();
    stops.push(stopFirstAuth);

    const signUp = async (name: string, email: string) => {
      const browser = openBrowser(authUrl);
      const password = randomBytes(16).toString('hex');
      const challenge = { [challengeHeader]: challengeToken };
      const asked = { name, email, password };
      await expectOk(
        await browser.ask('POST', '/api/auth/sign-up/email', asked, challenge),
        'sign-up',
      );
      const mail = (await readFileOutbox(outbox)).filter(({ to }) => to === email).at(-1);
      const link = /https?:\/\/\S+/u.exec(mail?.text ?? '')?.[0] ?? '';
      const token = URL.parse(link)?.searchParams.get('token') ?? '';
      await expectOk(await browser.ask('POST', '/verify-email', { token, password }), 'verify');
      await expectOk(
        await browser.ask('POST', '/api/auth/sign-in/email', { email, password }),
        'sign-in',
      );
      const person = await store.people.byEmail(email);
      if (person === undefined) throw new Error(`the sign-up of ${email} made no person`);
      return { person, browser };
    };
    const ada = await signUp('Ada', 'ada@people.example');
    const olu = await signUp('Olu', 'olu@people.example');

    // The servers' client, which proves itself by its key when it introspects.
    const serverKey = await generateKeyPair('ES256', { extractable: true });
    const serverClientAnswer = await expectOk(
      await olu.browser.ask('POST', '/api/auth/oauth2/create-client', {
        client_name: 'PUNI MCP',
        token_endpoint_auth_method: 'private_key_jwt',
        jwks: { keys: [{ ...(await exportJWK(serverKey.publicKey)), alg: 'ES256' }] },
        grant_types: ['authorization_code'],
        redirect_uris: [redirectUri],
      }),
      "the registration of the servers' client",
    );
    const { client_id: serverClient } = (await serverClientAnswer.json()) as { client_id: string };
    await stopFirstAuth();
    stops.push(await startAuth(serverClient));
    const { kty, crv, x, y, d } = await exportJWK(serverKey.privateKey);
    const serverSettings = {
      PUNI_AUTH_URL: authUrl,
      PUNI_MCP_CLIENT_ID: serverClient,
      PUNI_MCP_CLIENT_KEY: JSON.stringify({ kty, crv, x, y, d }),
    };
    stops.push(
      await startEntry('mcp', mcpEntry, {
        ...serverSettings,
        PUNI_MCP_URL: `http://127.0.0.1:${String(mcpPort)}`,
        PUNI_MCP_PORT: String(mcpPort),
      }),
    );
    const dpopServer = await composeMcp(
      readMcpSettings({
        ...serverSettings,
        PUNI_MCP_URL: `http://127.0.0.1:${String(dpopPort)}`,
        PUNI_MCP_PORT: String(dpopPort),
      }),
      { bearerAgentTokens: 'refused' },
    );
    dpopServer.http.listen({ hostname: '127.0.0.1', port: dpopPort, reusePort: false });
    stops.push(async () => {
      await dpopServer.http.stop(true);
    });
    for (const id of ['org-a', 'org-b']) {
      await store.transactionRunner.run(async () => {
        await store.organizations.add({ id, name: id.toUpperCase(), slug: id });
        await store.memberships.add({ organization: id, person: olu.person.id, role: 'owner' });
        await store.memberships.add({ organization: id, person: ada.person.id, role: 'member' });
      });
    }

    /** The MCP client at `resource`, whose fetch keeps what the resource answered. */
    const openTransport = (
      resource: string,
      options: { authProvider?: OAuthClientProvider; fetch?: typeof fetch } = {},
    ) => {
      const seen: PuniSeenAnswer[] = [];
      const send = options.fetch ?? fetch;
      const transport = new StreamableHTTPClientTransport(new URL(resource), {
        ...(options.authProvider && { authProvider: options.authProvider }),
        fetch: async (address, init) => {
          const answer = await send(address, init);
          if (String(address) === resource) {
            seen.push({ status: answer.status, challenge: answer.headers.get('www-authenticate') });
          }
          return answer;
        },
      });
      return { transport, seen };
    };

    /**
     * The real client's authorization code flow for `resource`: it finds auth through the
     * resource's RFC 9728 document, registers itself at auth by RFC 7591, Ada authorizes and consents in `organization` with `choice`, and
     * the client redeems its code. Returns its provider, which holds the tokens.
     */
    const authorize = async (
      resource: string,
      organization: string,
      choice: Readonly<Record<string, string | boolean>>,
    ) => {
      const state = createClientProvider();
      const { transport, seen } = openTransport(resource, { authProvider: state.provider });
      const client = new Client({ name: 'notes', version: '1.0.0' });
      const refused = await client.connect(forwarding(transport)).then(
        () => undefined,
        (cause: unknown) => cause,
      );
      const asked = state.authorizationUrl();
      if (asked === undefined) {
        throw new Error(`the client asked no authorization: ${String(refused)}`, {
          cause: refused,
        });
      }
      const toConsent = await ada.browser.ask('GET', asked);
      const consentPage = new URL(toConsent.headers.get('location') ?? '', authUrl);
      const consented = await expectOk(
        await ada.browser.ask('POST', `/organizations/${organization}/consent-choices`, {
          oauth_query: consentPage.search.slice(1),
          ...choice,
        }),
        'the consent',
      );
      const { url } = (await consented.json()) as { readonly url: string };
      const code = new URL(url).searchParams.get('code');
      if (code === null) throw new Error(`the consent gave no code: ${url}`);
      await transport.finishAuth(code);
      return { ...state, firstAnswers: seen, authorizationUrl: asked, consentPage };
    };

    /** A connected MCP client, which sends the tokens `authorized` holds. */
    const connect = async (
      resource: string,
      options: { authProvider?: OAuthClientProvider; fetch?: typeof fetch } = {},
    ) => {
      const { transport, seen } = openTransport(resource, options);
      const client = new Client({ name: 'notes', version: '1.0.0' });
      await client.connect(forwarding(transport));
      stops.push(() => client.close());
      return { client, seen };
    };

    /**
     * A DPoP-bound token for `resource` by the device flow: the device asks, a fixture approves it
     * as Ada in org-a from her session, since approval is 060.4's route, and the device redeems the
     * code with a proof of its key.
     */
    const delegateToDevice = async (resource: string) => {
      // Rows auth reads as its adapter wrote them; neither holds a secret column.
      const adapter = store.betterAuthDatabase(
        authSchemaOptions({ scimCredentialHashSecret: randomBytes(32).toString('base64') }),
      );
      const key = await createProofKey();
      const created = await expectOk(
        await ada.browser.ask('POST', '/api/auth/oauth2/create-client', {
          token_endpoint_auth_method: 'none',
          grant_types: [deviceGrant],
          scope: 'mcp:read mcp:write',
        }),
        'the registration of the device client',
      );
      const { client_id: deviceClient } = (await created.json()) as { client_id: string };
      const postForm = (path: string, fields: Record<string, string>, headers = {}) =>
        fetch(`${authUrl}/api/auth${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
          body: new URLSearchParams(fields),
        });
      const requested = await expectOk(
        await postForm('/device/code', {
          client_id: deviceClient,
          scope: 'mcp:read',
          resource,
          dpop_jkt: key.thumbprint,
          new_agent_name: 'Laptop',
          host_name: 'laptop.example.test',
          targets: 'org:org-a/mcp:demo',
        }),
        'the device request',
      );
      const { device_code: deviceCode } = (await requested.json()) as { device_code: string };
      const stored = `sha256:${createHash('sha256').update(deviceCode).digest('base64url')}`;
      const sessions = await readRawRows(store, 'session', ['id', 'userId']);
      const session = sessions.find(({ userId }) => userId === ada.person.id)?.['id'];
      await adapter.update({
        model: 'deviceCode',
        where: [{ field: 'deviceCode', value: stored }],
        update: { status: 'approved', userId: ada.person.id, lastPolledAt: null },
      });
      await adapter.update({
        model: 'device_extension',
        where: [{ field: 'deviceCode', value: stored }],
        update: { organization: 'org-a', approvingSession: session },
      });
      const tokenAddress = `${authUrl}/api/auth/oauth/token`;
      const fields = { grant_type: deviceGrant, client_id: deviceClient, device_code: deviceCode };
      const proof = await signProof(key, { method: 'POST', address: tokenAddress });
      const redeemed = await expectOk(
        await postForm('/oauth/token', fields, { dpop: proof }),
        'the device redemption',
      );
      const { access_token: token } = (await redeemed.json()) as { access_token: string };
      /** Sends each request with the token and a new proof of the device's key, as RFC 9449 has it. */
      const sendWithProof: typeof fetch = Object.assign(
        async (address: string | URL | Request, init?: RequestInit) => {
          const method = init?.method ?? 'GET';
          const headers = new Headers(init?.headers);
          headers.set('authorization', `DPoP ${token}`);
          const url = address instanceof Request ? address.url : new URL(address).href;
          headers.set('dpop', await signProof(key, { method, address: url, token }));
          return fetch(address, { ...init, headers });
        },
        { preconnect: fetch.preconnect },
      );
      return { token, sendWithProof };
    };

    /** Removes Ada from `organization` as its owner does, by auth's route. */
    const removeAda = async (organization: string) => {
      await expectOk(
        await olu.browser.ask('POST', `/organizations/${organization}/selection`),
        'the owner selecting the organization',
      );
      await expectOk(
        await olu.browser.ask('DELETE', `/organizations/${organization}/members/${ada.person.id}`),
        'the removal of Ada',
      );
    };

    return {
      authUrl,
      mcpResource,
      dpopResource,
      ada,
      authorize,
      connect,
      delegateToDevice,
      removeAda,
      readConsentOptions: async () =>
        (await (await ada.browser.ask('GET', '/consent-options')).json()) as {
          readonly organizations: readonly { readonly id: string }[];
        },
      close,
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

export type PuniTestMcpFlow = Awaited<ReturnType<typeof openMcpFlow>>;
