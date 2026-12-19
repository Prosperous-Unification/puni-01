import { hostname } from 'node:os';
import { type ArkErrors, type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniAgentToken,
  PuniAuthAnswer,
  PuniDeviceClient,
  PuniDeviceCode,
  PuniDeviceCodeRequest,
  PuniResourceAnswer,
} from './contract';
import { signDpopProof } from './dpop-proof';
import type { PuniKeyHandle } from './key-handle';

const deviceGrantType = 'urn:ietf:params:oauth:grant-type:device_code';
const answerTimeoutMs = 30_000;
/** RFC 8628 3.2: a client polls every 5 seconds where auth names no interval. */
const defaultIntervalSeconds = 5;

const metadata = type({ token_endpoint: 'string', 'device_authorization_endpoint?': 'string' });
const deviceAnswer = type({
  device_code: 'string > 0',
  user_code: 'string > 0',
  verification_uri: 'string > 0',
  'verification_uri_complete?': 'string',
  expires_in: 'number > 0',
  'interval?': 'number > 0',
});
// RFC 6749 5.1: expires_in is recommended, not required.
const tokenAnswer = type({
  access_token: 'string > 0',
  token_type: 'string',
  'expires_in?': 'number',
  'scope?': 'string',
});
const errorAnswer = type({ error: 'string', 'error_description?': 'string' });

type PuniSent =
  | { readonly answer: Response; readonly text: string }
  | { readonly unanswered: string; readonly unreached: true };

async function send(address: string, init: RequestInit): Promise<PuniSent> {
  try {
    const answer = await fetch(address, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(answerTimeoutMs),
    });
    return { answer, text: await answer.text() };
  } catch (cause) {
    return {
      unanswered: `${address} could not be reached: ${describeCause(cause)}`,
      unreached: true,
    };
  }
}

const json = type('string.json.parse');

function jsonOf(text: string): unknown {
  const parsed = json(text);
  return parsed instanceof type.errors ? undefined : parsed;
}

/**
 * The OAuth answer of `sent`: its value where `read` takes it, its refusal where it is one. A
 * successful answer `read` does not take is told by the members it got wrong, never by its body,
 * which may carry a token.
 */
function answerOf<Value>(
  address: string,
  sent: PuniSent,
  read: (body: unknown) => Value | ArkErrors,
): PuniAuthAnswer<Value> {
  if ('unanswered' in sent) return sent;
  const body = jsonOf(sent.text);
  const status = String(sent.answer.status);
  if (!sent.answer.ok) {
    const refusal = errorAnswer(body);
    if (!(refusal instanceof type.errors)) {
      return { refusal: { error: refusal.error, description: refusal.error_description ?? '' } };
    }
    return { unanswered: `${address} answered ${status} with no OAuth answer: ${sent.text}` };
  }
  const value = read(body);
  if (!(value instanceof type.errors)) return { value };
  const wrong = [
    ...new Set(
      value.issues.map(({ path }) => (path.length === 0 ? 'the body' : path.map(String).join('.'))),
    ),
  ];
  return {
    unanswered: `${address} answered ${status} with no OAuth answer: wrong or missing ${wrong.join(', ')}`,
  };
}

function postForm(address: string, fields: Readonly<Record<string, string>>, proof?: string) {
  return send(address, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      ...(proof !== undefined && { dpop: proof }),
    },
    body: new URLSearchParams(fields),
  });
}

function proofOf(key: PuniKeyHandle, method: string, address: string, token?: string) {
  return signDpopProof(key, {
    method,
    address,
    token,
    jti: crypto.randomUUID(),
    issuedAt: new Date(),
  });
}

async function endpointsOf(authUrl: string) {
  const address = `${authUrl}/.well-known/oauth-authorization-server`;
  return answerOf(address, await send(address, { method: 'GET' }), (body) => metadata(body));
}

/**
 * Asks auth, by the endpoints its RFC 8414 document names, for a device code that carries the
 * key's thumbprint as `dpop_jkt`, so that only a proof by that key redeems it, with the agent,
 * scope, targets, lifetime and host name R19 asks for. The host name is the machine's where none
 * is given; auth shows it as claimed.
 */
async function requestDeviceCode(
  request: PuniDeviceCodeRequest,
  key: PuniKeyHandle,
): Promise<PuniAuthAnswer<PuniDeviceCode>> {
  const endpoints = await endpointsOf(request.authUrl);
  if (!('value' in endpoints)) return endpoints;
  const { device_authorization_endpoint: address, token_endpoint: tokenEndpoint } = endpoints.value;
  if (address === undefined) {
    return { unanswered: `auth at ${request.authUrl} names no device_authorization_endpoint` };
  }
  const { lifetimeSeconds, targets } = request;
  const fields = {
    client_id: request.client,
    scope: request.scope,
    resource: request.resource,
    dpop_jkt: await key.thumbprint(),
    ...('existing' in request.agent
      ? { agent: request.agent.existing }
      : { new_agent_name: request.agent.newName }),
    ...(targets.length > 0 && { targets: targets.join(' ') }),
    ...(lifetimeSeconds !== undefined && { lifetime_seconds: String(lifetimeSeconds) }),
    host_name: request.hostName ?? hostname(),
  };
  return answerOf(address, await postForm(address, fields), (body) => {
    const read = deviceAnswer(body);
    if (read instanceof type.errors) return read;
    return {
      deviceCode: read.device_code,
      userCode: read.user_code,
      verificationUri: read.verification_uri,
      verificationUriComplete: read.verification_uri_complete,
      expiresInSeconds: read.expires_in,
      intervalSeconds: read.interval ?? defaultIntervalSeconds,
      tokenEndpoint,
    };
  });
}

async function redeemDeviceCode(
  { code, client, resource }: Parameters<PuniDeviceClient['redeemDeviceCode']>[0],
  key: PuniKeyHandle,
): Promise<PuniAuthAnswer<PuniAgentToken>> {
  const address = code.tokenEndpoint;
  const fields = {
    grant_type: deviceGrantType,
    device_code: code.deviceCode,
    client_id: client,
    resource,
  };
  const proof = await proofOf(key, 'POST', address);
  return answerOf(address, await postForm(address, fields, proof), (body) => {
    const read = tokenAnswer(body);
    if (read instanceof type.errors) return read;
    return {
      accessToken: read.access_token,
      tokenType: read.token_type,
      expiresInSeconds: read.expires_in,
      scope: read.scope,
    };
  });
}

async function sendWithProof(
  { address, method, json }: Parameters<PuniDeviceClient['sendWithProof']>[0],
  token: string,
  key: PuniKeyHandle,
): Promise<PuniAuthAnswer<PuniResourceAnswer>> {
  const sent = await send(address, {
    method,
    headers: {
      authorization: `DPoP ${token}`,
      dpop: await proofOf(key, method, address, token),
      accept: 'application/json, text/event-stream',
      ...(json !== undefined && { 'content-type': 'application/json' }),
    },
    ...(json !== undefined && { body: JSON.stringify(json) }),
  });
  if ('unanswered' in sent) return sent;
  const challenge = sent.answer.headers.get('www-authenticate') ?? undefined;
  return { value: { status: sent.answer.status, body: sent.text, challenge } };
}

export function createDeviceClient(): PuniDeviceClient {
  return { requestDeviceCode, redeemDeviceCode, sendWithProof };
}
