import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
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
  expiresInSeconds: 600,
  intervalSeconds: 5,
  tokenEndpoint: 'https://auth.example.test/api/auth/oauth/token',
};

const pending = { refusal: { error: 'authorization_pending', description: '' } } as const;
const unreached = {
  unanswered: 'https://auth.example.test/api/auth/oauth/token could not be reached: timed out',
  unreached: true,
} as const;
const agentToken: PuniAuthAnswer<PuniAgentToken> = {
  value: { accessToken: 'agent-token-1', tokenType: 'DPoP', expiresInSeconds: 300 },
};

/** A JWT-shaped token for `aud`; nothing here checks its signature. */
function tokenFor(aud: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'at+jwt' })}.${encode({ aud, sub: 'agent_1' })}.c2ln`;
}

async function openAuthCommand(script: PuniTestAuthScript) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./auth-command.test-host');
  return host.openAuthCommand(script);
}

describe('[p20] puni dash auth login', () => {
  test('stores an absolute key path where --directory is relative, so a call from elsewhere opens the same key', async () => {
    const command = await openAuthCommand({
      deviceCode: { value: code },
      redemptions: [agentToken],
    });
    const run = await command.run('dash auth login', { ...loginRequest, directory: 'agent/auth' });
    expect(run.code).toBe(0);
    expect(command.credentials()).toEqual({
      [resolve('agent/auth/credential.json')]: {
        token: 'agent-token-1',
        key: resolve('agent/auth/agent-key.jwk'),
      },
    });
  });

  test('asks again, more slowly, where auth is not reached while it polls', async () => {
    const command = await openAuthCommand({
      deviceCode: { value: code },
      redemptions: [pending, unreached, pending, agentToken],
    });
    const run = await command.run('dash auth login', loginRequest);
    expect(run).toMatchObject({ code: 0, stderr: '' });
    // RFC 8628 3.5: after a connection failure the client polls less often.
    expect(command.seen.waits).toEqual([5, 5, 10, 10]);
    expect(Object.values(command.credentials())).toHaveLength(1);
  });

  test('names the last failure, exits 1 and stores nothing where auth is not reached before the code expires', async () => {
    const command = await openAuthCommand({
      deviceCode: { value: { ...code, expiresInSeconds: 10 } },
      redemptions: [unreached, unreached],
    });
    expect(await command.run('dash auth login', loginRequest)).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${unreached.unanswered}; auth was not reached before the device code expired in 10 seconds; nothing was stored\n`,
    });
    expect(command.seen.waits).toEqual([5, 10]);
    expect(command.credentials()).toEqual({});
  });

  test('says so where auth names no lifetime for the token', async () => {
    const command = await openAuthCommand({
      deviceCode: { value: code },
      redemptions: [{ value: { accessToken: 'agent-token-1', tokenType: 'DPoP' } }],
    });
    const credentialPath = resolve('/home/agent/.config/puni/auth/credential.json');
    expect(await command.run('dash auth login', loginRequest)).toEqual({
      code: 0,
      stdout: `Stored the agent token for https://mcp.example.test/mcp in ${credentialPath}; auth named no lifetime for it.\n`,
      stderr: '',
    });
  });
});

describe('[p20] puni dash auth call', () => {
  const resource = 'https://mcp.example.test/mcp';
  const credentials = {
    '/agent/credential.json': { token: tokenFor(resource), key: '/agent/agent-key.jwk' },
  };
  const request = { kind: 'dash auth call', tool: 'whoami', directory: '/agent' } as const;

  test('exits 1, not 2, where the resource answers with a server error of its own', async () => {
    const command = await openAuthCommand({
      deviceCode: { value: code },
      credentials,
      resourceAnswer: {
        value: {
          status: 503,
          body: '{"error":"temporarily_unavailable","error_description":"auth is unavailable"}',
        },
      },
    });
    expect(await command.run('dash auth call', request)).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${resource} failed to answer the call with 503: temporarily_unavailable: auth is unavailable\n`,
    });
  });

  test('reads the answer to the call from an event stream, as the accept header offers', async () => {
    const answer = {
      jsonrpc: '2.0',
      id: 1,
      // JSON-RPC names the member; a bare key would be a name the lint bars.
      ['result']: { content: [{ type: 'text', text: '{"sub":"agent_1"}' }] },
    };
    const notice = { jsonrpc: '2.0', method: 'notifications/message', params: {} };
    const command = await openAuthCommand({
      deviceCode: { value: code },
      credentials,
      resourceAnswer: {
        value: {
          status: 200,
          body: `event: message\ndata: ${JSON.stringify(notice)}\n\nevent: message\nid: 2\ndata: ${JSON.stringify(answer)}\n\n`,
        },
      },
    });
    expect(await command.run('dash auth call', request)).toEqual({
      code: 0,
      stdout: '{"sub":"agent_1"}\n',
      stderr: '',
    });
  });
});
