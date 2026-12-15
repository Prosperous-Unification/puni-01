import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'bun:test';
import { SignJWT } from 'jose';
import {
  createTestDnsResolver,
  readRawRows,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import {
  deviceGrant,
  makeDeviceKey,
  makeProof,
  type PuniTestDeviceKey,
  resource,
} from './device-redemption.test-host';
import { openTokenFlow } from './token-endpoint.test-host';

const authUrl = 'http://auth.example.test';
const tokenAddress = `${authUrl}/api/auth/oauth/token`;
export const exchangeGrant = 'urn:ietf:params:oauth:grant-type:token-exchange';
const accessTokenType = 'urn:ietf:params:oauth:token-type:access_token';
const agentHost = 'agent.example.test';
/** Resolves, by the test resolver, to an address of a private network. */
export const privateHost = 'private.example.test';

type Fields = Readonly<Record<string, string>>;

/** A certificate that signs itself, for `host` alone, made by openssl in a directory of its own. */
async function createCertificate(host: string) {
  const directory = mkdtempSync(join(tmpdir(), 'puni-exchange-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'];
  const names = ['-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`];
  const files = ['-keyout', 'key.pem', '-out', 'certificate.pem'];
  const done = Bun.spawnSync(['openssl', ...request, ...names, ...files], {
    cwd: directory,
    stderr: 'pipe',
  });
  if (done.exitCode !== 0) throw new Error(`openssl failed: ${done.stderr.toString()}`);
  return {
    certificate: await Bun.file(join(directory, 'certificate.pem')).text(),
    key: await Bun.file(join(directory, 'key.pem')).text(),
  };
}

/** A proof by the parent's key for an exchange of `subjectToken`, its `ath` that token's hash. */
export function makeParentProof(key: PuniTestDeviceKey, subjectToken: string) {
  const ath = createHash('sha256').update(subjectToken).digest('base64url');
  return new SignJWT({ htm: 'POST', htu: tokenAddress, jti: randomUUID(), ath })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

/**
 * Auth whose safe fetch reaches a client's metadata document over HTTPS on `agentHost`, a test host
 * of this machine, trusting the certificate made for it. Ada, signed in, approves device requests of
 * two clients: one that registered itself (DCR) and one whose id is its document's address (CIMD).
 */
export async function openExchangeFlow(dialect: 'sqlite' | 'postgres') {
  const { certificate, key } = await createCertificate(agentHost);
  /** The document's own address, which is its client id; known once the server has a port. */
  let cimdClient = '';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: certificate, key },
    fetch: (request) => {
      if (new URL(request.url).pathname !== '/agent.json') {
        return new Response('not found', { status: 404 });
      }
      return Response.json({
        client_id: cimdClient,
        client_name: 'Research agent',
        grant_types: [deviceGrant, exchangeGrant],
        token_endpoint_auth_method: 'none',
        scope: 'mcp:read mcp:write',
      });
    },
  });
  onTestFinished(() => server.stop(true));
  cimdClient = `https://${agentHost}:${String(server.port)}/agent.json`;
  const outbound = {
    dnsResolver: createTestDnsResolver({ addresses: new Map([[privateHost, ['fd00::7']]]) }),
    testHosts: new Map([[agentHost, '127.0.0.1']]),
    // The authority of the certificate made above, which no system store holds.
    transport: (url: URL, init: BunFetchRequestInit) =>
      sendWithinMachine(url, { ...init, tls: { ...init.tls, ca: certificate } }),
  };
  const flow = await openTokenFlow(dialect, { outbound });
  const { auth, http, store, ada, session } = flow;
  const { adapter } = await auth.$context;
  const now = new Date();
  await adapter.create({
    model: 'oauthResource',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: { identifier: resource, name: 'MCP', createdAt: now, updatedAt: now },
  });

  const postForm = (path: string, fields: Fields, headers: Fields = {}) =>
    http.handle(
      new Request(`${authUrl}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(fields),
      }),
    );

  /** A client that registers itself by RFC 7591, with no cookie. */
  const registerClient = async () => {
    const answer = await http.handle(
      new Request(`${authUrl}/api/auth/oauth2/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Notes agent',
          token_endpoint_auth_method: 'none',
          grant_types: [deviceGrant, exchangeGrant],
          scope: 'mcp:read mcp:write',
        }),
      }),
    );
    if (!answer.ok) throw new Error(`the client was refused: ${await answer.text()}`);
    return ((await answer.json()) as { readonly client_id: string }).client_id;
  };

  /** Asks oauth-provider for `client` as the consent page does, which resolves a document's client. */
  const findClient = (client: string) =>
    flow.ask('GET', `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(client)}`);

  /** The resource server's registration is 060.8's; the client may ask for its tokens. */
  const linkResource = async (client: string) => {
    await adapter.create({
      model: 'oauthClientResource',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { clientId: client, resourceId: resource, createdAt: new Date() },
    });
  };

  /** A token of a delegation of Ada's to a new agent of `client`, bound to `key` (040.2's flow). */
  const issueParentToken = async (client: string, parentKey: PuniTestDeviceKey) => {
    const agent = `agent_${randomUUID()}`;
    await store.agents.add({
      id: agent,
      kind: 'ai_agent',
      name: 'Parent',
      organization: 'org-a',
      owner: ada.id,
    });
    const asked = await postForm('/device/code', {
      client_id: client,
      scope: 'mcp:read mcp:write',
      resource,
      dpop_jkt: parentKey.thumbprint,
      agent,
      targets: 'org:org-a/mcp:notes',
    });
    if (!asked.ok) throw new Error(`the device request was refused: ${await asked.text()}`);
    const { device_code: deviceCode } = (await asked.json()) as { readonly device_code: string };
    // Approval is 060.4's route, so these are the rows it leaves.
    await adapter.update({
      model: 'deviceCode',
      where: [{ field: 'deviceCode', value: deviceCode }],
      update: { status: 'approved', userId: ada.id, lastPolledAt: null },
    });
    await adapter.update({
      model: 'device_extension',
      where: [{ field: 'deviceCode', value: deviceCode }],
      update: { organization: 'org-a', approvingSession: session },
    });
    const redeemed = await postForm(
      '/oauth/token',
      { grant_type: deviceGrant, client_id: client, device_code: deviceCode },
      { dpop: await makeProof(parentKey) },
    );
    if (!redeemed.ok) throw new Error(`the device code was refused: ${await redeemed.text()}`);
    return {
      agent,
      token: ((await redeemed.json()) as { readonly access_token: string }).access_token,
    };
  };

  /** An exchange of `subjectToken` by `client`, with a proof of each key; `fields` change it. */
  const exchange = async (
    client: string,
    {
      subjectToken,
      parentKey,
      childKey,
    }: {
      readonly subjectToken: string;
      readonly parentKey: PuniTestDeviceKey;
      readonly childKey: PuniTestDeviceKey;
    },
    fields: Fields = {},
  ) =>
    postForm(
      '/oauth/token',
      {
        grant_type: exchangeGrant,
        client_id: client,
        subject_token: subjectToken,
        subject_token_type: accessTokenType,
        subject_token_proof: await makeParentProof(parentKey, subjectToken),
        new_agent_name: 'Child',
        scope: 'mcp:read',
        ...fields,
      },
      { dpop: await makeProof(childKey) },
    );

  const readClients = async () =>
    (await readRawRows(store, 'oauthClient', ['clientId'])).map(({ clientId }) => clientId);

  return {
    ...flow,
    cimdClient,
    registerClient,
    findClient,
    linkResource,
    issueParentToken,
    exchange,
    readClients,
    makeDeviceKey,
    makeProof,
  };
}
