import { describe, expect, onTestFinished, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cliEntry = join(import.meta.dir, 'entrypoint.ts');
const resource = 'https://mcp.example.test/mcp';

/** A JWT-shaped token for the resource; nothing here checks its signature. */
function agentToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'at+jwt' })}.${encode({ aud: resource, sub: 'agent_1' })}.c2ln`;
}

/** An empty directory that is also HOME, removed after the test. */
function makeScratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-cli-auth-files-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

/** `puni dash auth call whoami` from the entry file, as a process of its own. */
async function callIn(directory: string) {
  const child = Bun.spawn(
    [process.execPath, cliEntry, 'dash', 'auth', 'call', 'whoami', '--directory', directory],
    {
      cwd: directory,
      env: { PATH: process.env['PATH'] ?? '', HOME: directory },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

function writeCredential(
  directory: string,
  credential: string = JSON.stringify({
    token: agentToken(),
    key: join(directory, 'agent-key.jwk'),
  }),
): string {
  const path = join(directory, 'credential.json');
  writeFileSync(path, credential, { mode: 0o600 });
  return path;
}

describe('[p20] puni dash auth call refuses, naming it, a key or credential file it cannot use', () => {
  test('a key file the credential names that is missing, and makes no new key', async () => {
    const directory = makeScratchDirectory();
    const credentialPath = writeCredential(directory);
    const keyPath = join(directory, 'agent-key.jwk');
    expect(await callIn(directory)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: the key file ${keyPath} that ${credentialPath} names is missing; sign in again with puni dash auth login\n`,
    });
    expect(existsSync(keyPath)).toBe(false);
  });

  test('a key file others can read', async () => {
    const directory = makeScratchDirectory();
    writeCredential(directory);
    const keyPath = join(directory, 'agent-key.jwk');
    writeFileSync(keyPath, '{}\n');
    chmodSync(keyPath, 0o644);
    expect(await callIn(directory)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: the key file ${keyPath} has mode 644, which lets others read it; run chmod 600 on it\n`,
    });
  });

  test('a key file that holds no key', async () => {
    const directory = makeScratchDirectory();
    writeCredential(directory);
    const keyPath = join(directory, 'agent-key.jwk');
    writeFileSync(keyPath, '{"kty":"RSA"}\n', { mode: 0o600 });
    const called = await callIn(directory);
    expect(called.code).toBe(2);
    expect(called.stderr).toStartWith(
      `error: the key file ${keyPath} holds no private P-256 JWK: `,
    );
  });

  test('a credential file puni did not write', async () => {
    const directory = makeScratchDirectory();
    const credentialPath = writeCredential(directory, '{"token":"t"}\n');
    const called = await callIn(directory);
    expect(called.code).toBe(2);
    expect(called.stderr).toStartWith(
      `error: the credential file ${credentialPath} is not one puni wrote: `,
    );
    expect(called.stderr).toEndWith('; sign in again to replace it\n');
  });
});
