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

/**
 * Auth configured with `resource`, to which it links the device's client, and Ada, a member of
 * org-a. `approve` writes the rows an approval by auth's route leaves, naming a live session of
 * hers; `decide` asks that route itself, in Ada's browser.
 */
export async function openDeviceFlow(dialect: 'sqlite' | 'postgres') {
  const flow = await openTokenFlow(dialect);
  const { auth, http, store, ada, session } = flow;
  const context = await auth.$context;
  await store.organizations.add({ id: 'org-a', name: 'A', slug: 'a' });
  await store.memberships.add({ organization: 'org-a', person: ada.id, role: 'member' });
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
      targets: 'org:org-a/mcp:notes',
      ...fields,
    });

  /** A device's request, with the user code a person types and the device code it polls with. */
  const startDeviceRequest = async (key: PuniTestDeviceKey, fields: Fields = {}) => {
    const answer = await askDeviceCode({
      dpop_jkt: key.thumbprint,
      ...(fields['new_agent_name'] === undefined && { agent }),
      host_name: 'laptop.example.test',
      ...fields,
    });
    if (!answer.ok) throw new Error(`the device request was refused: ${await answer.text()}`);
    const started = (await answer.json()) as {
      readonly device_code: string;
      readonly user_code: string;
    };
    return { deviceCode: started.device_code, userCode: started.user_code };
  };

  const requestDeviceCode = async (key: PuniTestDeviceKey, fields: Fields = {}) =>
    (await startDeviceRequest(key, fields)).deviceCode;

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

  /** Approves or denies the request of `userCode` by auth's route, in `browser`, Ada's by default. */
  const decide = (
    userCode: string,
    decision: 'approval' | 'denial',
    browser: Pick<typeof flow, 'ask'> = flow,
  ) => browser.ask('POST', `/device-requests/${userCode}/${decision}`);

  return {
    ...flow,
    agent,
    client,
    askDeviceCode,
    startDeviceRequest,
    requestDeviceCode,
    decide,
    allowPoll,
    approve,
    redeem,
    readExtensions,
    readDeviceGrants,
  };
}
