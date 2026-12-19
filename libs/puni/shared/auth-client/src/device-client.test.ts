import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateJwkThumbprint, decodeProtectedHeader, EmbeddedJWK, jwtVerify } from 'jose';
import type { PuniDeviceCodeRequest } from './contract';

/** An empty directory, removed after the test. */
function makeScratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-auth-client-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

interface PuniSeenRequest {
  readonly path: string;
  readonly form: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Auth as the device client sees it: its RFC 8414 document, a device endpoint and a token
 * endpoint, which answer `answers` by path, and keep each request they were sent.
 */
function startAuth(answers: Readonly<Record<string, () => Response>>) {
  const seen: PuniSeenRequest[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const { pathname, origin } = new URL(request.url);
      if (pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          token_endpoint: `${origin}/oauth/token`,
          device_authorization_endpoint: `${origin}/device/code`,
        });
      }
      const text = await request.text();
      seen.push({
        path: pathname,
        form: Object.fromEntries(new URLSearchParams(text)),
        headers: Object.fromEntries(request.headers),
      });
      return answers[pathname]?.() ?? new Response('no such route', { status: 404 });
    },
  });
  onTestFinished(() => server.stop(true));
  return { url: server.url.origin, seen };
}

const deviceAnswer = () =>
  Response.json({
    device_code: 'device-code-1',
    user_code: 'ABCD-EFGH',
    verification_uri: 'https://auth.example.test/device',
    expires_in: 600,
    interval: 5,
  });

const asked = (authUrl: string): PuniDeviceCodeRequest => ({
  authUrl,
  client: 'cli-client',
  resource: 'https://mcp.example.test/mcp',
  scope: 'mcp:read',
  agent: { newName: 'Laptop' },
  targets: ['org:org-a/mcp:demo'],
  lifetimeSeconds: 3600,
  hostName: 'laptop.example.test',
});

async function openRepositories() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createDeviceClient } = await import('./device-client.repository');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createKeyFiles } = await import('./key-file.repository');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createCredentialFiles } = await import('./credential-file.repository');
  return {
    client: createDeviceClient(),
    keyFiles: createKeyFiles(),
    credentialFiles: createCredentialFiles(),
  };
}

test('[p10] the device request carries dpop_jkt and the credential file holds only the agent token', async () => {
  const { client, keyFiles, credentialFiles } = await openRepositories();
  const directory = makeScratchDirectory();
  const auth = startAuth({
    '/device/code': deviceAnswer,
    '/oauth/token': () =>
      Response.json({
        access_token: 'agent-token-1',
        token_type: 'DPoP',
        expires_in: 300,
        scope: 'mcp:read',
      }),
  });
  const key = await keyFiles.openKey(join(directory, 'agent-key.jwk'));
  const thumbprint = await key.signer.thumbprint();

  const requested = await client.requestDeviceCode(asked(auth.url), key.signer);
  assert.ok('value' in requested, JSON.stringify(requested));
  expect(auth.seen[0]?.form).toEqual({
    client_id: 'cli-client',
    scope: 'mcp:read',
    resource: 'https://mcp.example.test/mcp',
    dpop_jkt: thumbprint,
    new_agent_name: 'Laptop',
    targets: 'org:org-a/mcp:demo',
    lifetime_seconds: '3600',
    host_name: 'laptop.example.test',
  });
  expect(requested.value).toMatchObject({
    userCode: 'ABCD-EFGH',
    intervalSeconds: 5,
    tokenEndpoint: `${auth.url}/oauth/token`,
  });

  const redeemed = await client.redeemDeviceCode(
    { code: requested.value, client: 'cli-client', resource: 'https://mcp.example.test/mcp' },
    key.signer,
  );
  assert.ok('value' in redeemed, JSON.stringify(redeemed));
  const tokenRequest = auth.seen[1];
  expect(tokenRequest?.form).toEqual({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: 'device-code-1',
    client_id: 'cli-client',
    resource: 'https://mcp.example.test/mcp',
  });
  // The proof is by the key whose thumbprint the request carried, for the token endpoint.
  const proof = tokenRequest?.headers['dpop'] ?? '';
  const { payload, protectedHeader } = await jwtVerify(proof, EmbeddedJWK, { typ: 'dpop+jwt' });
  expect(await calculateJwkThumbprint(protectedHeader.jwk ?? {})).toBe(thumbprint);
  expect(payload).toMatchObject({ htm: 'POST', htu: `${auth.url}/oauth/token` });
  expect(payload['ath']).toBeUndefined();

  const credentialPath = join(directory, 'credential.json');
  await credentialFiles.writeCredential(credentialPath, {
    token: redeemed.value.accessToken,
    key: key.reference,
  });
  const written: unknown = JSON.parse(readFileSync(credentialPath, 'utf8'));
  expect(written).toEqual({ token: 'agent-token-1', key: join(directory, 'agent-key.jwk') });
  expect(statSync(credentialPath).mode & 0o777).toBe(0o600);
  expect(await credentialFiles.credentialAt(credentialPath)).toEqual({
    token: 'agent-token-1',
    key: join(directory, 'agent-key.jwk'),
  });
  expect(await credentialFiles.credentialAt(join(directory, 'none.json'))).toBeUndefined();
});

test('[p10] the key file adapter is a KeyHandle that signs by a key file only its owner reads, and returns no private key material', async () => {
  const { keyFiles } = await openRepositories();
  const directory = makeScratchDirectory();
  const path = join(directory, 'keys', 'agent-key.jwk');
  const key = await keyFiles.openKey(path);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const { d: privatePart } = JSON.parse(readFileSync(path, 'utf8')) as { readonly d: string };
  expect(privatePart).toMatch(/^[\w-]{43}$/u);

  expect(Object.keys(key.signer).sort()).toEqual(['alg', 'publicJwk', 'sign', 'thumbprint']);
  const publicJwk = await key.signer.publicJwk();
  expect(Object.keys(publicJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
  expect(JSON.stringify({ ...key, publicJwk })).not.toContain(privatePart);
  expect(await key.signer.thumbprint()).toBe(await calculateJwkThumbprint(publicJwk));

  // The key is kept: opened again, the file gives the same key.
  const again = await keyFiles.openKey(path);
  expect(await again.signer.thumbprint()).toBe(await key.signer.thumbprint());

  chmodSync(path, 0o644);
  await assert.rejects(keyFiles.openKey(path), (cause: unknown) => {
    expect(String(cause)).toContain(`the key file ${path} has mode 644`);
    return true;
  });
});

test('[p10] a call to a resource carries the token and a proof bound to it; refusals and silence are told apart', async () => {
  const { client, keyFiles } = await openRepositories();
  const directory = makeScratchDirectory();
  const key = await keyFiles.openKey(join(directory, 'agent-key.jwk'));
  const auth = startAuth({
    '/device/code': () =>
      Response.json(
        { error: 'invalid_request', error_description: 'targets: no such target' },
        { status: 400 },
      ),
    '/mcp': () =>
      Response.json({ ok: true }, { headers: { 'www-authenticate': 'DPoP error="none"' } }),
  });
  expect(await client.requestDeviceCode(asked(auth.url), key.signer)).toEqual({
    refusal: { error: 'invalid_request', description: 'targets: no such target' },
  });

  const answered = await client.sendWithProof(
    { address: `${auth.url}/mcp?page=2`, method: 'POST', json: { jsonrpc: '2.0' } },
    'agent-token-1',
    key.signer,
  );
  expect(answered).toEqual({
    value: { status: 200, body: '{"ok":true}', challenge: 'DPoP error="none"' },
  });
  const sent = auth.seen.at(-1);
  expect(sent?.headers['authorization']).toBe('DPoP agent-token-1');
  const proof = sent?.headers['dpop'] ?? '';
  expect(decodeProtectedHeader(proof).alg).toBe('ES256');
  const { payload } = await jwtVerify(proof, EmbeddedJWK);
  const tokenHash = new Bun.CryptoHasher('sha256').update('agent-token-1').digest('base64url');
  expect(payload).toMatchObject({ htm: 'POST', htu: `${auth.url}/mcp`, ath: tokenHash });

  const silent = await client.requestDeviceCode(asked('http://127.0.0.1:1'), key.signer);
  assert.ok('unanswered' in silent);
  expect(silent.unanswered).toStartWith(
    'http://127.0.0.1:1/.well-known/oauth-authorization-server could not be reached: ',
  );
});
