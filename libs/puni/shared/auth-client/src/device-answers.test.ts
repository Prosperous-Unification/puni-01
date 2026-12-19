import { describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** An empty directory, removed after the test. */
function makeScratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-auth-answers-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

/** A token endpoint that answers every request with `answer`. */
function startTokenEndpoint(answer: () => Response): string {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answer });
  onTestFinished(() => server.stop(true));
  return `${server.url.origin}/oauth/token`;
}

const codeAt = (tokenEndpoint: string) => ({
  deviceCode: 'device-code-1',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://auth.example.test/device',
  expiresInSeconds: 600,
  intervalSeconds: 5,
  tokenEndpoint,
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

async function redeemAt(tokenEndpoint: string) {
  const { client, keyFiles } = await openRepositories();
  const key = await keyFiles.openKey(join(makeScratchDirectory(), 'agent-key.jwk'));
  return client.redeemDeviceCode(
    { code: codeAt(tokenEndpoint), client: 'cli-client', resource: 'https://mcp.example.test/mcp' },
    key.signer,
  );
}

describe('[p20] the token answer', () => {
  test('without expires_in is a token whose lifetime auth did not name, as RFC 6749 5.1 allows', async () => {
    const endpoint = startTokenEndpoint(() =>
      Response.json({ access_token: 'agent-token-1', token_type: 'DPoP' }),
    );
    expect(await redeemAt(endpoint)).toEqual({
      value: {
        accessToken: 'agent-token-1',
        tokenType: 'DPoP',
        expiresInSeconds: undefined,
        scope: undefined,
      },
    });
  });

  test('that is successful but not a token answer is told by its wrong members, never by its body', async () => {
    const endpoint = startTokenEndpoint(() =>
      Response.json({ access_token: 'agent-token-9', expires_in: 300 }),
    );
    const redeemed = await redeemAt(endpoint);
    assert.ok('unanswered' in redeemed, JSON.stringify(redeemed));
    expect(redeemed.unanswered).toBe(
      `${endpoint} answered 200 with no OAuth answer: wrong or missing token_type`,
    );
    expect(JSON.stringify(redeemed)).not.toContain('agent-token-9');
  });

  test('that never comes is marked unreached, so that a poll may ask again', async () => {
    const redeemed = await redeemAt('http://127.0.0.1:1/oauth/token');
    assert.ok('unanswered' in redeemed, JSON.stringify(redeemed));
    expect(redeemed.unreached).toBe(true);
  });
});

describe('[p20] the key and credential files', () => {
  test('a key opened only where it exists fails naming the missing file, and makes none', async () => {
    const { keyFiles } = await openRepositories();
    const path = join(makeScratchDirectory(), 'agent-key.jwk');
    await assert.rejects(keyFiles.openExistingKey(path), (cause: unknown) => {
      expect(String(cause)).toContain(`there is no key file at ${path}`);
      return true;
    });
    expect(existsSync(path)).toBe(false);

    const made = await keyFiles.openKey(path);
    const opened = await keyFiles.openExistingKey(path);
    expect(await opened.signer.thumbprint()).toBe(await made.signer.thumbprint());
  });

  test('a relative XDG_CONFIG_HOME is ignored, as the XDG base directory specification says', async () => {
    const { credentialFiles } = await openRepositories();
    const named = process.env['XDG_CONFIG_HOME'];
    onTestFinished(() => {
      if (named === undefined) delete process.env['XDG_CONFIG_HOME'];
      else process.env['XDG_CONFIG_HOME'] = named;
    });
    process.env['XDG_CONFIG_HOME'] = 'relative/config';
    const directory = credentialFiles.defaultDirectory();
    expect(isAbsolute(directory)).toBe(true);
    expect(directory).toBe(join(homedir(), '.config', 'puni', 'auth'));
  });
});
