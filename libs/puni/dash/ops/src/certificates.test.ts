import { afterEach, describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { createCertificates } from './certificates.resource';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A runner that really runs each command, as `openssl` must for these tests to mean anything. */
const processRunner = {
  run(argv: readonly string[], options: { readonly cwd: string }) {
    const done = Bun.spawnSync([...argv], { cwd: options.cwd, stdout: 'pipe', stderr: 'pipe' });
    return {
      kind: 'exited',
      exitCode: done.exitCode,
      stdout: done.stdout.toString(),
      stderr: done.stderr.toString(),
    } as const;
  },
} as unknown as PuniProcessRunner;

/** Certificates kept under a fresh data directory, and where that is. */
function fresh() {
  const root = mkdtempSync(join(tmpdir(), 'puni-certs-'));
  roots.push(root);
  const fileSystem = {
    exists: (path: string) => existsSync(path),
    homeDirectory: () => root,
    write: (path: string, text: string) => {
      writeFileSync(path, text);
    },
  } as unknown as PuniFileSystem;
  const certificates = createCertificates({
    processRunner,
    fileSystem,
    ambientEnvironment: { variables: () => ({ XDG_DATA_HOME: join(root, 'data') }) },
  });
  return { root, certificates };
}

/** What `openssl` says about `args`, and whether it succeeded. */
function openssl(...args: string[]) {
  const done = Bun.spawnSync(['openssl', ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { ok: done.exitCode === 0, said: `${done.stdout.toString()}${done.stderr.toString()}` };
}

const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);

describe('[p20] the certificate authorities', () => {
  test('an authority is made private, and is never replaced', () => {
    const { root, certificates } = fresh();

    const made = certificates.makeAuthority('platform');

    expect(made.certificate).toBe(join(root, 'data', 'puni', 'certs', 'platform', 'ca.pem'));
    expect(modeOf(join(root, 'data', 'puni', 'certs'))).toBe('700');
    expect(modeOf(made.key)).toBe('600');
    expect(openssl('x509', '-in', made.certificate, '-noout', '-text').said).toContain('CA:TRUE');
    assert.throws(() => certificates.makeAuthority('platform'), {
      message: new RegExp('is never replaced'),
    });
  });

  test('a client certificate is signed by its authority, and the other authority refuses it', () => {
    const { certificates } = fresh();
    const platform = certificates.makeAuthority('platform');
    const sessions = certificates.makeAuthority('sessions');

    const issued = certificates.issue({
      name: 'm1plat1',
      authority: 'platform',
      use: 'client',
      addresses: [],
    });

    expect(modeOf(issued.key)).toBe('600');
    expect(openssl('verify', '-CAfile', platform.certificate, issued.certificate).ok).toBe(true);
    expect(openssl('verify', '-CAfile', sessions.certificate, issued.certificate).ok).toBe(false);
    const text = openssl('x509', '-in', issued.certificate, '-noout', '-text').said;
    expect(text).toContain('TLS Web Client Authentication');
    expect(text).toContain('DNS:m1plat1');
  });

  test('a server certificate names its addresses, and one with none is refused', () => {
    const { certificates } = fresh();
    certificates.makeAuthority('sessions');

    const issued = certificates.issue({
      name: 'm4agentproxy1',
      authority: 'sessions',
      use: 'server',
      addresses: ['192.0.2.10', 'collector.example.test'],
    });

    const text = openssl('x509', '-in', issued.certificate, '-noout', '-text').said;
    expect(text).toContain('TLS Web Server Authentication');
    expect(text).toContain('IP Address:192.0.2.10');
    expect(text).toContain('DNS:collector.example.test');
    assert.throws(
      () =>
        certificates.issue({ name: 'm5x1', authority: 'sessions', use: 'server', addresses: [] }),
      { message: new RegExp('give --address') },
    );
  });

  test('issuing is refused with no authority, a bad name, or a certificate already there', () => {
    const { certificates } = fresh();
    const request = {
      name: 'm1plat1',
      authority: 'platform',
      use: 'client',
      addresses: [],
    } as const;

    assert.throws(() => certificates.issue(request), {
      message: new RegExp("the platform authority doesn't exist"),
    });
    certificates.makeAuthority('platform');
    assert.throws(() => certificates.issue({ ...request, name: 'Bad Name' }), {
      message: new RegExp('is not a node name'),
    });
    certificates.issue(request);
    assert.throws(() => certificates.issue(request), { message: new RegExp('is never replaced') });
  });
});

// Hosted qualification range fixture.
