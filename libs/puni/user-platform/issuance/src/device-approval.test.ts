import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PuniTarget } from '@puni-monorepo/user-platform-domain';
import type {
  PuniDeviceCode,
  PuniDeviceCodeRedeemer,
  PuniDeviceExtension,
  PuniDeviceRequestCode,
  PuniStoredDeviceCode,
} from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-16T10:00:00Z');
const later = new Date('2026-12-17T10:00:00Z');
const storedCode = 'sha256:stored' as PuniStoredDeviceCode;
const asked = { person: 'ada', session: 'session-1', userCode: 'ABCD-EFGH' };

const extension: PuniDeviceExtension = {
  agent: 'agent-1',
  scopes: ['mcp:read'],
  targets: ['org:org-a/mcp:notes' as PuniTarget],
  lifetimeSeconds: 3600,
  hostName: 'laptop.example.test',
  dpopJkt: 'k'.repeat(43),
};

/** In-memory ports that record, in order, each lock taken and each read and write. */
function openPorts({ isMember = true }: { readonly isMember?: boolean } = {}) {
  const steps: string[] = [];
  const step = <Value>(name: string, value: Value) => {
    steps.push(name);
    return Promise.resolve(value);
  };
  const code: PuniDeviceRequestCode = {
    id: 'code-1',
    storedCode,
    status: 'pending',
    client: 'client-1',
    scopes: ['mcp:read'],
    expiresAt: later,
  };
  const ports = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: { lock: (key: string) => step(`lock ${key}`, undefined) },
    clock: { now: () => now },
    ids: { unique: () => 'unique' },
    sessions: {
      byId: (id: string) =>
        step('read session', { id, person: 'ada', expiresAt: later, reauthenticatedAt: now }),
    },
    memberships: {
      byKey: (key: { readonly organization: string; readonly person: string }) =>
        step('read membership', isMember ? { ...key, role: 'member' as const } : undefined),
    },
    agents: {
      byId: (id: string) =>
        step('read agent', {
          id,
          kind: 'ai_agent' as const,
          name: 'Scribe',
          organization: 'org-a',
          owner: 'ada',
        }),
      add: () => step('add agent', undefined),
    },
    rollouts: { stateOf: () => step('read rollout', 'off' as const) },
    ssoConnections: { byId: () => step('read connection', undefined) },
    clientOrigins: { originOf: () => step('read client origin', 'registration' as const) },
    dcrSettings: { dcrSettingOf: () => step('read DCR setting', 'allowed' as const) },
    namedClients: new Set<string>(),
    deviceRequestCodes: {
      byUserCode: () => step('read code', code),
      decide: ({ status }: { readonly status: string }) =>
        step(`decide ${status}`, 'decided' as const),
    },
    deviceExtensions: {
      ofStoredCode: () => step('read request', extension),
      recordApproval: () => step('record approval', undefined),
    },
    reauthenticationWaysOf: () => step('read ways', ['password', 'sign-in'] as const),
  };
  return { ports, steps };
}

const writesAndLocks = (steps: readonly string[]) =>
  steps.filter((name) => !name.startsWith('read '));

describe('[p10] deciding on a device request', () => {
  test("an approval takes the organization's lock and then the session's before it judges, and decides once", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { approveDeviceRequest } = await import('./device-approval');
    const { ports, steps } = openPorts();
    expect(await approveDeviceRequest(ports, asked)).toEqual({ decision: { status: 'approved' } });
    expect(steps.slice(0, 5)).toEqual([
      'read code',
      'read request',
      'lock organization:org-a',
      'lock session:session-1',
      'read session',
    ]);
    expect(writesAndLocks(steps)).toEqual([
      'lock organization:org-a',
      'lock session:session-1',
      'decide approved',
      'record approval',
    ]);
  });

  test('a refused approval decides nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { approveDeviceRequest } = await import('./device-approval');
    const { ports, steps } = openPorts({ isMember: false });
    expect(await approveDeviceRequest(ports, asked)).toMatchObject({
      refusal: { error: 'not-a-member' },
    });
    expect(writesAndLocks(steps)).toEqual(['lock organization:org-a', 'lock session:session-1']);
  });

  test('a denial takes the same locks in the same order, and asks no membership', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { denyDeviceRequest } = await import('./device-approval');
    const { ports, steps } = openPorts({ isMember: false });
    expect(await denyDeviceRequest(ports, asked)).toEqual({ decision: { status: 'denied' } });
    expect(steps).toEqual([
      'read code',
      'read request',
      'lock organization:org-a',
      'lock session:session-1',
      'read session',
      'decide denied',
    ]);
  });
});

const tokenAddress = 'http://auth.example.test/api/auth/oauth/token';

/** A redemption of a code approved from session-1 in org-a, with a right DPoP proof. */
async function openRedemption(options: { readonly isMember?: boolean } = {}) {
  const { ports, steps } = openPorts(options);
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  const dpopProof = await new SignJWT({ htm: 'POST', htu: tokenAddress, jti: 'proof-1' })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
    .setIssuedAt(now)
    .sign(privateKey);
  const approved = {
    ...extension,
    dpopJkt: await calculateJwkThumbprint(jwk, 'sha256'),
    organization: 'org-a',
    approvingSession: 'session-1',
  };
  const redeemed: PuniDeviceCode = {
    storedCode,
    client: 'client-1',
    person: 'ada',
    scopes: ['mcp:read'],
    resources: ['https://mcp.example.test/mcp'],
  };
  // As the plugin's: its checks, then the code spent outside a transaction of auth.
  const deviceCodes: PuniDeviceCodeRedeemer = {
    async redeem(deviceCode, { authorize, prepare }) {
      authorize(redeemed);
      const prepared = await prepare(redeemed);
      steps.push(`spend ${deviceCode}`);
      return { redeemed, prepared };
    },
  };
  const context = {
    ...ports,
    client: 'client-1',
    issuer: 'http://auth.example.test',
    tokenAddress,
    deviceCodes,
    dpopProof,
    dpopProofs: {
      recordUse: () => (steps.push('record proof'), Promise.resolve('first-use' as const)),
    },
    grants: {
      add: () => (steps.push('add grant'), Promise.resolve()),
      byId: () => Promise.resolve(undefined),
    },
    tokenSigner: { sign: () => Promise.resolve('token') },
    authorizationCodes: {} as never,
    consentedGrants: {} as never,
    refreshTokens: {} as never,
    deviceExtensions: { ofStoredCode: () => Promise.resolve(approved) },
  };
  return { context, steps };
}

const grantRequest = {
  grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  device_code: 'device-code',
} as const;

describe('[p10] redeeming an approved device code', () => {
  test("judges the approval again under the organization's lock and then the session's, before it writes", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { redeemDeviceGrant } = await import('./device');
    const { context, steps } = await openRedemption();
    expect(await redeemDeviceGrant(context, grantRequest)).toMatchObject({ token_type: 'DPoP' });
    expect(writesAndLocks(steps)).toEqual([
      'spend device-code',
      'lock organization:org-a',
      'lock session:session-1',
      'record proof',
      'add grant',
    ]);
    const judged = steps.slice(steps.indexOf('lock session:session-1') + 1);
    expect(judged.slice(0, 2)).toEqual(['read session', 'read membership']);
  });

  test('a refused one leaves the spent code and nothing else', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { redeemDeviceGrant } = await import('./device');
    const { context, steps } = await openRedemption({ isMember: false });
    await rejects(redeemDeviceGrant(context, grantRequest), (failure: Error) =>
      failure.message.includes('the approval no longer holds'),
    );
    expect(writesAndLocks(steps)).toEqual([
      'spend device-code',
      'lock organization:org-a',
      'lock session:session-1',
    ]);
  });
});
