import { createHash, randomUUID } from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { readRawRows } from '@puni-monorepo/user-platform-testing';
import { openTokenFlow } from './token-endpoint.test-host';

const authUrl = 'http://auth.example.test';
const tokenAddress = `${authUrl}/api/auth/oauth/token`;
export const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
export const resource = 'https://mcp.example.test/mcp';

type Fields = Readonly<Record<string, string>>;

export async function makeDeviceKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, thumbprint: await calculateJwkThumbprint(jwk, 'sha256') };
}

export type PuniTestDeviceKey = Awaited<ReturnType<typeof makeDeviceKey>>;

export function makeProof(key: PuniTestDeviceKey, claims: Readonly<Record<string, unknown>> = {}) {
  return new SignJWT({ htm: 'POST', htu: tokenAddress, jti: randomUUID(), ...claims })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

/** The text a device-code row holds in place of `deviceCode`. */
export function storedHashOf(deviceCode: string): string {
  return `sha256:${createHash('sha256').update(deviceCode).digest('base64url')}`;
}

/** Approval is 060.4's route, so `approve` writes the rows it leaves, naming a live session. */
export async function openDeviceFlow(dialect: 'sqlite' | 'postgres') {
  const flow = await openTokenFlow(dialect);
  const { auth, http, store, ada, session } = flow;
  const context = await auth.$context;
  await context.adapter.create({
    model: 'oauthResource',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: { identifier: resource, name: 'MCP', createdAt: new Date(), updatedAt: new Date() },
  });
  const agent = `agent_${randomUUID()}`;
  await store.agents.add({
    id: agent,
    kind: 'ai_agent',
    name: 'Scribe',
    organization: 'org-a',
    owner: ada.id,
  });

  const registered = await flow.send('POST', '/oauth2/create-client', {
    token_endpoint_auth_method: 'none',
    grant_types: [deviceGrant],
    scope: 'mcp:read mcp:write',
  });
  if (!registered.ok) throw new Error(`the client was refused: ${await registered.text()}`);
  const { client_id: client } = (await registered.json()) as { readonly client_id: string };
  // The resource server's registration is 060.8's; the client may ask for its tokens.
  await context.adapter.create({
    model: 'oauthClientResource',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: { clientId: client, resourceId: resource, createdAt: new Date() },
  });

  // As a device sends it, with no cookie and no origin.
  const postForm = (path: string, fields: Fields, headers: Fields = {}) =>
    http.handle(
      new Request(`${authUrl}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(fields),
      }),
    );

  const askDeviceCode = (fields: Fields) =>
    postForm('/device/code', {
      client_id: client,
      scope: 'mcp:read',
      resource,
      ...fields,
    });

  const requestDeviceCode = async (key: PuniTestDeviceKey, fields: Fields = {}) => {
    const answer = await askDeviceCode({
      dpop_jkt: key.thumbprint,
      ...(fields['new_agent_name'] === undefined && { agent }),
      host_name: 'laptop.example.test',
      ...fields,
    });
    if (!answer.ok) throw new Error(`the device request was refused: ${await answer.text()}`);
    return ((await answer.json()) as { readonly device_code: string }).device_code;
  };

  const allowPoll = (deviceCode: string) =>
    context.adapter.update({
      model: 'deviceCode',
      where: [{ field: 'deviceCode', value: deviceCode }],
      update: { lastPolledAt: null },
    });

  const approve = async (deviceCode: string) => {
    await context.adapter.update({
      model: 'deviceCode',
      where: [{ field: 'deviceCode', value: deviceCode }],
      update: { status: 'approved', userId: ada.id, lastPolledAt: null },
    });
    await context.adapter.update({
      model: 'device_extension',
      where: [{ field: 'deviceCode', value: deviceCode }],
      update: { organization: 'org-a', approvingSession: session },
    });
  };

  const redeem = (deviceCode: string, proof?: string) =>
    postForm(
      '/oauth/token',
      { grant_type: deviceGrant, client_id: client, device_code: deviceCode },
      proof === undefined ? {} : { dpop: proof },
    );

  const readExtensions = async () =>
    [...(await readRawRows(store, 'device_extension', ['deviceCode', 'dpopJkt']))].sort((a, b) =>
      String(a['deviceCode']).localeCompare(String(b['deviceCode'])),
    );

  const readDeviceGrants = async () =>
    (await flow.readRaw('grant', 'authorizedBy')).filter((by) => by === 'device');

  return {
    ...flow,
    agent,
    client,
    askDeviceCode,
    requestDeviceCode,
    allowPoll,
    approve,
    redeem,
    readExtensions,
    readDeviceGrants,
  };
}
