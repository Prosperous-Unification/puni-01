import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiBag } from 'di-bag';
import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { readGrantId } from '@puni-monorepo/user-platform-contracts';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import {
  authSchemaOptions,
  storeModule,
  storeRepositoryModule,
} from '@puni-monorepo/user-platform-store';
import { openTestStore, readRawRows } from '@puni-monorepo/user-platform-testing';
import { createProofKey, gatewayUrl, openTestSocket, signSocketProof } from './admission.test-host';
import { composeGateway } from './composition';

export { runOnEachDialect } from '@puni-monorepo/user-platform-testing';

const authEntry = join(import.meta.dir, '../../auth/src/main.ts');
/** The gateway's client, which auth names its feed's reader and its resource's introspector. */
const gatewayClient = 'gateway-server';
const organization = 'org-a';
/** As auth's abuse guards name it, and as the fe's sign-up page sends it. */
const challengeHeader = 'x-challenge-token';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';

type PuniStop = () => Promise<void> | void;

function reservePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = Number(probe.url.port);
  void probe.stop(true);
  return port;
}

/**
 * A reverse proxy on loopback at `port` in front of auth at `upstream`, as auth stands behind one in
 * a deployment, so auth's issuer is the proxy's address. It passes every request through as it came
 * and holds a gateway command for `holdCommands` ms while that is set; `commandArrived` settles at
 * the next one it is sent.
 */
function startProxy(port: number, upstream: string) {
  let holdMilliseconds = 0;
  let arrived = Promise.withResolvers<undefined>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    // The feed's stream may bring nothing for longer than Bun's default idle limit.
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname, search } = new URL(request.url);
      if (pathname === '/api/auth/gateway/commands') {
        arrived.resolve(undefined);
        arrived = Promise.withResolvers<undefined>();
        if (holdMilliseconds > 0) await Bun.sleep(holdMilliseconds);
      }
      return fetch(new URL(`${pathname}${search}`, upstream), {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        decompress: false,
      });
    },
  });
  return {
    holdCommands: (milliseconds: number) => {
      holdMilliseconds = milliseconds;
    },
    commandArrived: () => arrived.promise,
    stop: () => server.stop(true),
  };
}

/** Runs auth's entry with Bun on `settings` alone, until the stop it answers, once it listens. */
async function startAuth(settings: Readonly<Record<string, string>>): Promise<PuniStop> {
  const child = Bun.spawn([process.execPath, authEntry], {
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
  while (!said.includes('auth: listening on port ')) {
    const { done, value } = await reader.read();
    if (done) break;
    said += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  if (!said.includes('auth: listening on port ')) {
    await stop();
    throw new Error(`auth did not start: it said ${JSON.stringify(said)}; its errors are above`);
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
  return async (method: string, path: string, body?: object, more: Record<string, string> = {}) => {
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const answer = await fetch(new URL(path, authUrl), {
      method,
      redirect: 'manual',
      headers: {
        origin: authUrl,
        ...(cookie !== '' && { cookie }),
        ...(body && { 'content-type': 'application/json' }),
        ...more,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    for (const set of answer.headers.getSetCookie()) {
      const { name, value } = Bun.Cookie.parse(set);
      cookies.set(name, value);
    }
    return answer;
  };
}

/** The store's own event feed over `storeConfig`, to prune it as the daily job does. */
function openEventFeed(storeConfig: Awaited<ReturnType<typeof openTestStore>>['storeConfig']) {
  const container = DiBag.createBuilder()
    .withInstalledModules([storeModule, storeRepositoryModule])
    .withServices({
      storeConfig: DiBag.providerWithLifetime({
        provider: () => storeConfig,
        lifetime: 'singleton:one-per-container-tree',
      }),
      authAdapter: DiBag.providerWithLifetime({
        provider: ({
          betterAuthDatabase,
        }: {
          betterAuthDatabase: (options: BetterAuthOptions) => DBAdapter;
        }) => betterAuthDatabase(authSchemaOptions({ scimCredentialHashSecret: randomUUID() })),
        lifetime: 'singleton:one-per-container-tree',
      }),
    })
    .buildContainer();
  return { eventFeed: container.resolve('eventFeed'), close: () => container.close() };
}

/** A DPoP proof by `key` for `method` at `address`. */
function signProof(key: Awaited<ReturnType<typeof createProofKey>>, address: string) {
  return new SignJWT({ htm: 'POST', htu: address, jti: randomUUID() })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

/**
 * Auth, a process of its own entry file over an empty migrated store of `dialect`, whose gateway's
 * client, a fixture row, proves itself by a key the gateways here are given. Ada has signed up and
 * in and owns org-a, where Bo is a member; the memberships are fixture rows. `close` ends it all.
 */
export async function openDeliveryFlow(dialect: 'sqlite' | 'postgres') {
  const directory = mkdtempSync(join(tmpdir(), 'puni-gw-delivery-'));
  const store = await openTestStore(dialect);
  const stops: PuniStop[] = [
    () => store.close(),
    () => {
      rmSync(directory, { recursive: true, force: true });
    },
  ];
  const close = async () => {
    for (const stop of stops.reverse()) await stop();
  };
  try {
    const adapter = store.betterAuthDatabase(
      authSchemaOptions({ scimCredentialHashSecret: randomBytes(32).toString('base64') }),
    );
    const clientKey = await generateKeyPair('ES256', { extractable: true });
    const now = new Date();
    await adapter.create({
      model: 'oauthClient',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: {
        clientId: gatewayClient,
        redirectUris: [],
        tokenEndpointAuthMethod: 'private_key_jwt',
        jwks: JSON.stringify({
          keys: [{ ...(await exportJWK(clientKey.publicKey)), alg: 'ES256' }],
        }),
        createdAt: now,
        updatedAt: now,
      },
    });
    const authPort = reservePort();
    const proxyPort = reservePort();
    const proxy = startProxy(proxyPort, `http://127.0.0.1:${String(authPort)}`);
    stops.push(() => proxy.stop());
    const authUrl = `http://127.0.0.1:${String(proxyPort)}`;
    const outbox = join(directory, 'outbox');
    const challengeToken = randomBytes(32).toString('base64url');
    const { storeConfig } = store;
    stops.push(
      await startAuth({
        PUNI_AUTH_URL: authUrl,
        PUNI_AUTH_PORT: String(authPort),
        PUNI_AUTH_SECRET: randomBytes(32).toString('base64'),
        PUNI_AUTH_SCIM_HASH_SECRET: randomBytes(32).toString('base64'),
        PUNI_SECRET_AUTH__COLUMN_KEY__V1: randomBytes(32).toString('base64'),
        PUNI_AUTH_CHALLENGE_TOKEN: challengeToken,
        PUNI_EMAIL_OUTBOX: outbox,
        PUNI_AUTH_GATEWAY_URL: gatewayUrl,
        PUNI_AUTH_RESOURCES: JSON.stringify({
          [gatewayUrl]: { claims: {}, introspectionClient: gatewayClient },
        }),
        ...(storeConfig.dialect === 'postgres'
          ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
          : { PUNI_STORE_FILE: storeConfig.file }),
      }),
    );

    const ask = openBrowser(authUrl);
    const email = 'ada@people.example';
    const password = randomBytes(16).toString('hex');
    const challenge = { [challengeHeader]: challengeToken };
    await expectOk(
      await ask('POST', '/api/auth/sign-up/email', { name: 'Ada', email, password }, challenge),
      'sign-up',
    );
    const mail = (await readFileOutbox(outbox)).filter(({ to }) => to === email).at(-1);
    const link = /https?:\/\/\S+/u.exec(mail?.text ?? '')?.[0] ?? '';
    const token = URL.parse(link)?.searchParams.get('token') ?? '';
    await expectOk(await ask('POST', '/verify-email', { token, password }), 'verify');
    await expectOk(await ask('POST', '/api/auth/sign-in/email', { email, password }), 'sign-in');
    const ada = await store.people.byEmail(email);
    if (ada === undefined) throw new Error(`the sign-up of ${email} made no person`);
    const bo = { id: 'person-bo' };
    await store.transactionRunner.run(async () => {
      await store.people.add({
        id: bo.id,
        name: 'Bo',
        email: 'bo@people.example',
        emailVerified: true,
      });
      await store.organizations.add({ id: organization, name: 'Org A', slug: organization });
      await store.memberships.add({ organization, person: ada.id, role: 'owner' });
      await store.memberships.add({ organization, person: bo.id, role: 'member' });
    });

    const { kty, crv, x, y, d } = await exportJWK(clientKey.privateKey);
    /** A gateway on loopback; it tails the feed and runs the backstop only where asked. */
    const openGateway = async ({
      feed,
      backstop,
    }: {
      readonly feed: 'tailed' | 'withheld';
      readonly backstop: 'run' | 'not-run';
    }) => {
      const composed = await composeGateway({
        PUNI_AUTH_URL: authUrl,
        PUNI_GW_URL: gatewayUrl,
        PUNI_GW_PORT: '0',
        PUNI_GW_CLIENT_ID: gatewayClient,
        PUNI_SECRET_GW__CLIENT_KEY__V1: JSON.stringify({ kty, crv, x, y, d }),
      });
      composed.http.listen({ hostname: '127.0.0.1', port: 0 });
      stops.push(async () => {
        await composed.http.stop(true);
      });
      if (feed === 'tailed') {
        const tailing = composed.startFeed();
        stops.push(tailing.stop);
        await tailing.opened;
      }
      if (backstop === 'run') stops.push(composed.startBackstop());
      const address = `ws://127.0.0.1:${String(composed.http.server?.port)}/socket`;
      return { openSocket: () => openTestSocket(address, authUrl) };
    };

    /** Ada selects org-a, which answers her self token for the gateway. */
    const issueSelfToken = async () => {
      const selected = await expectOk(
        await ask('POST', `/organizations/${organization}/selection`),
        'the selection of org-a',
      );
      const { selfToken } = (await selected.json()) as { selfToken?: { token: string } };
      if (selfToken === undefined) throw new Error('the selection answered no self token');
      return selfToken.token;
    };

    /**
     * A delegation of Ada's in org-a to a new agent by the device flow, for the gateway: the device
     * asks, a fixture approves it from her session, since approval is a route of its own, and the
     * device redeems the code with a proof of its key. Answers the DPoP-bound token, its grant and
     * the key.
     */
    const delegateToDevice = async () => {
      const key = await createProofKey();
      const created = await expectOk(
        await ask('POST', '/api/auth/oauth2/create-client', {
          token_endpoint_auth_method: 'none',
          grant_types: [deviceGrant],
          scope: 'mcp:read',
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
          resource: gatewayUrl,
          dpop_jkt: key.thumbprint,
          new_agent_name: 'Laptop',
          host_name: 'laptop.example.test',
          targets: `org:${organization}`,
        }),
        'the device request',
      );
      const { device_code: deviceCode } = (await requested.json()) as { device_code: string };
      const stored = `sha256:${createHash('sha256').update(deviceCode).digest('base64url')}`;
      const sessions = await readRawRows(store, 'session', ['id', 'userId']);
      const session = sessions.find(({ userId }) => userId === ada.id)?.['id'];
      await adapter.update({
        model: 'deviceCode',
        where: [{ field: 'deviceCode', value: stored }],
        update: { status: 'approved', userId: ada.id, lastPolledAt: null },
      });
      await adapter.update({
        model: 'device_extension',
        where: [{ field: 'deviceCode', value: stored }],
        update: { organization, approvingSession: session },
      });
      const tokenAddress = `${authUrl}/api/auth/oauth/token`;
      const fields = { grant_type: deviceGrant, client_id: deviceClient, device_code: deviceCode };
      const redeemed = await expectOk(
        await postForm('/oauth/token', fields, { dpop: await signProof(key, tokenAddress) }),
        'the device redemption',
      );
      const { access_token: accessToken } = (await redeemed.json()) as { access_token: string };
      const { puni_grant: grant } = decodeJwt(accessToken);
      if (typeof grant !== 'string') throw new Error('the delegation token names no grant');
      return { token: accessToken, grant, key, client: deviceClient };
    };

    const feed = openEventFeed(storeConfig);
    stops.push(() => feed.close());

    return {
      organization,
      bo: bo.id,
      membersTopic: `org:${organization}/members`,
      openGateway,
      issueSelfToken,
      delegateToDevice,
      /** Ada, org-a's owner, gives Bo `role` by auth's route, which appends its event. */
      changeBoRole: async (role: 'admin' | 'member') => {
        await expectOk(
          await ask('PATCH', `/organizations/${organization}/members/${bo.id}`, { role }),
          `Bo's role change to ${role}`,
        );
      },
      /** Ada revokes `grant` by auth's route, which appends grant-revoked. */
      revoke: async (grant: string) => {
        await expectOk(
          await ask('POST', `/organizations/${organization}/delegations/${grant}/revocation`),
          `the revocation of ${grant}`,
        );
      },
      /** Whether `grant` is active or revoked, as auth stored it. */
      grantState: async (grant: string) => {
        const id = readGrantId(grant).value;
        return id && (await store.grants.byId(id))?.state;
      },
      /** Holds each gateway command at the proxy for `milliseconds`, before auth sees it. */
      holdCommands: proxy.holdCommands,
      commandArrived: proxy.commandArrived,
      /** Auth's gateway command route, asked with `token` by `client`, a public one, not the gateway's. */
      sendCommandAs: (client: string, { token, grant }: { token: string; grant: string }) =>
        fetch(`${authUrl}/api/auth/gateway/commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: client,
            token,
            command: 'revoke-delegation',
            grant,
          }),
        }),
      /** Prunes every event the feed holds, as the daily job does those older than 24 hours. */
      pruneFeed: () => feed.eventFeed.prune(new Date(Date.now() + 60_000)),
      signSocketProof,
      close,
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

export type PuniTestDeliveryFlow = Awaited<ReturnType<typeof openDeliveryFlow>>;
