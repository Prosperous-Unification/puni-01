import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import type { PuniAgentToken, PuniAuthAnswer } from '@puni-monorepo/shared-auth-client';
import type { PuniTestAuthScript } from './auth-command.test-host';

const loginRequest = {
  kind: 'dash auth login',
  authUrl: 'https://auth.example.test',
  client: 'cli-client',
  resource: 'https://mcp.example.test/mcp',
  scope: 'mcp:read',
  agent: { newName: 'Laptop' },
  targets: ['org:org-a/mcp:demo'],
  hostName: 'laptop.example.test',
} as const;

const code = {
  deviceCode: 'device-code-1',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://auth.example.test/device',
  verificationUriComplete: 'https://auth.example.test/device?user_code=ABCD-EFGH',
  expiresInSeconds: 600,
  intervalSeconds: 5,
  tokenEndpoint: 'https://auth.example.test/api/auth/oauth/token',
};

const refusal = (error: string, description = '') => ({ refusal: { error, description } }) as const;
const pending = refusal('authorization_pending');
const agentToken = (tokenType = 'DPoP'): PuniAuthAnswer<PuniAgentToken> => ({
  value: { accessToken: 'agent-token-1', tokenType, expiresInSeconds: 300, scope: 'mcp:read' },
});

/** A JWT-shaped token for `aud`; nothing here checks its signature. */
function tokenFor(aud: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'at+jwt' })}.${encode({ aud, sub: 'agent_1' })}.c2ln`;
}

async function openAuthCommand(script: PuniTestAuthScript) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./auth-command.test-host');
  return { ...host, command: host.openAuthCommand(script) };
}

test('[p20] puni dash auth parses its login and call command lines', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { authParser } = await import('./group');
  const login = [
    ...['login', '--auth', 'https://auth.example.test/', '--client', 'cli-client'],
    ...['--resource', 'https://mcp.example.test/mcp', '--scope', 'mcp:read'],
    ...['--new-agent', 'Laptop', '--targets', 'org:org-a/mcp:demo'],
    ...['--host-name', 'laptop.example.test'],
  ];
  expect(parse(authParser, login)).toEqual({
    success: true,
    value: { ...loginRequest, kind: 'dash auth login' },
  });
  expect(parse(authParser, ['login', '--auth', 'https://a.example.test'])).toMatchObject({
    success: false,
  });
  expect(
    parse(authParser, ['call', 'add-note', '--arguments', '{"text":"tea"}', '--directory', 'd']),
  ).toEqual({
    success: true,
    value: {
      kind: 'dash auth call',
      tool: 'add-note',
      arguments: '{"text":"tea"}',
      directory: 'd',
    },
  });
});

test('[p10] the command asks for a code naming the agent, polls at the interval auth names, and stores only the agent token and its key reference', async () => {
  const { command, defaultDirectory, thumbprint } = await openAuthCommand({
    deviceCode: { value: code },
    redemptions: [pending, refusal('slow_down'), pending, agentToken()],
  });
  const keyPath = `${defaultDirectory}/agent-key.jwk`;
  const credentialPath = `${defaultDirectory}/credential.json`;
  expect(await command.run('dash auth login', loginRequest)).toEqual({
    code: 0,
    stdout: `Stored the agent token for https://mcp.example.test/mcp in ${credentialPath}; it expires in 300 seconds.\n`,
    stderr: '',
  });
  const { authUrl, client, resource, scope, agent, targets, hostName } = loginRequest;
  expect(command.seen.deviceRequests).toEqual([
    {
      request: { authUrl, client, resource, scope, agent, targets, hostName },
      jkt: thumbprint,
    },
  ]);
  expect(command.seen.prompts).toEqual([
    `To let this agent act for you, open ${code.verificationUriComplete} and confirm the code ABCD-EFGH.\n`,
  ]);
  // RFC 8628 3.5: slow_down adds 5 seconds to every wait after it.
  expect(command.seen.waits).toEqual([5, 5, 10, 10]);
  expect(command.seen.redemptions).toEqual(
    Array.from({ length: 4 }, () => ({
      client: 'cli-client',
      resource: 'https://mcp.example.test/mcp',
    })),
  );
  expect(command.credentials()).toEqual({
    [credentialPath]: { token: 'agent-token-1', key: keyPath },
  });
});

describe('[p10] the command names each refusal and stores nothing', () => {
  const cases: readonly {
    readonly name: string;
    readonly script: PuniTestAuthScript;
    readonly code: number;
    readonly said: string;
  }[] = [
    {
      name: 'a refused device request',
      script: { deviceCode: refusal('invalid_request', 'targets: no such target') },
      code: 2,
      said: 'invalid_request: auth refused the device request: targets: no such target',
    },
    {
      name: 'a denial',
      script: { deviceCode: { value: code }, redemptions: [pending, refusal('access_denied')] },
      code: 2,
      said: 'access_denied: the device request was denied at auth; nothing was stored',
    },
    {
      name: 'a code auth says expired',
      script: { deviceCode: { value: code }, redemptions: [refusal('expired_token')] },
      code: 2,
      said: 'expired_token: the device code expired before it was approved; nothing was stored',
    },
    {
      name: 'a code no one approved in its lifetime',
      script: {
        deviceCode: { value: { ...code, expiresInSeconds: 10 } },
        redemptions: [pending, pending],
      },
      code: 2,
      said: 'expired_token: no one approved the device request in 10 seconds; nothing was stored',
    },
    {
      name: 'a proof auth refuses',
      script: {
        deviceCode: { value: code },
        redemptions: [refusal('invalid_dpop_proof', 'the proof is by another key')],
      },
      code: 2,
      said: 'invalid_dpop_proof: auth refused the device code: the proof is by another key',
    },
    {
      name: 'a token bound to no key',
      script: { deviceCode: { value: code }, redemptions: [agentToken('Bearer')] },
      code: 2,
      said: 'auth answered a Bearer token, not one bound to the key by DPoP; nothing was stored',
    },
    {
      name: 'an auth that does not answer',
      script: { deviceCode: { unanswered: 'https://auth.example.test could not be reached' } },
      code: 1,
      said: 'https://auth.example.test could not be reached',
    },
  ];
  test.each(cases)('$name', async ({ script, code: exitCode, said }) => {
    const { command } = await openAuthCommand(script);
    expect(await command.run('dash auth login', loginRequest)).toEqual({
      code: exitCode,
      stdout: '',
      stderr: `error: ${said}\n`,
    });
    expect(command.credentials()).toEqual({});
  });
});

test('[p10] puni dash auth call sends the stored token with a proof of its key to the resource it was minted for', async () => {
  const token = tokenFor('https://mcp.example.test/mcp');
  const credentials = { '/agent/credential.json': { token, key: '/agent/agent-key.jwk' } };
  const { command } = await openAuthCommand({
    deviceCode: { value: code },
    credentials,
    resourceAnswer: {
      value: {
        status: 200,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          // JSON-RPC names the member; a bare key would be a name the lint bars.
          ['result']: { content: [{ type: 'text', text: '{"notes":1}' }] },
        }),
      },
    },
  });
  const request = {
    kind: 'dash auth call',
    tool: 'add-note',
    arguments: '{"text":"tea"}',
    directory: '/agent',
  } as const;
  expect(await command.run('dash auth call', request)).toEqual({
    code: 0,
    stdout: '{"notes":1}\n',
    stderr: '',
  });
  expect(command.seen.keys).toEqual(['/agent/agent-key.jwk']);
  expect(command.seen.sent).toEqual([
    {
      address: 'https://mcp.example.test/mcp',
      token,
      json: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'add-note', arguments: { text: 'tea' } },
      },
    },
  ]);

  const refused = await openAuthCommand({
    deviceCode: { value: code },
    credentials,
    resourceAnswer: {
      value: {
        status: 401,
        body: '{"error":"invalid_token","error_description":"the grant has ended"}',
      },
    },
  });
  expect(await refused.command.run('dash auth call', request)).toEqual({
    code: 2,
    stdout: '',
    stderr:
      'error: https://mcp.example.test/mcp refused the call with 401: invalid_token: the grant has ended\n',
  });

  const signedOut = await openAuthCommand({ deviceCode: { value: code } });
  expect(await signedOut.command.run('dash auth call', { ...request, directory: '/none' })).toEqual(
    {
      code: 2,
      stdout: '',
      stderr:
        'error: no agent token at /none/credential.json; sign in first with puni dash auth login\n',
    },
  );
});
