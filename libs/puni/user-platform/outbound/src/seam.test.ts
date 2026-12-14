import { afterEach, describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';

const index = new URL('./index.ts', import.meta.url).pathname;

const host = 'keycloak.example.test';
const testHosts = new Map([[host, '127.0.0.1']]);
const dnsResolver: PuniDnsResolver = {
  txt: () => Promise.resolve({ outcome: 'missing' }),
  resolve: () => Promise.resolve({ outcome: 'missing' }),
};

const uninstalls: (() => void)[] = [];
afterEach(() => {
  for (const uninstall of uninstalls.splice(0)) uninstall();
});

/** An identity provider on loopback that names itself as it was asked, as Keycloak does. */
function serveDiscovery() {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const issuer = `http://${request.headers.get('host') ?? ''}/realms/one`;
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/certs`,
      });
    },
  });
}

describe('[p10] a test host', () => {
  test('passes the lookup check of the SSO plugin, with no origin trusted', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { installSafeFetch } = await import('./index');
    // eslint-disable-next-line no-restricted-syntax -- loaded only here, since the plugin is large
    const { fetchDiscoveryDocument } = await import('@better-auth/sso');
    using server = serveDiscovery();
    // The plugin's check before each request it makes: the name, then what `dns.lookup` says of it.
    const discover = (name: string) =>
      fetchDiscoveryDocument(
        `http://${name}:${String(server.port)}/.well-known/openid-configuration`,
        5000,
        () => false,
      );
    uninstalls.push(installSafeFetch({ dnsResolver, testHosts }));
    expect(await discover(host)).toMatchObject({
      jwks_uri: `http://${host}:${String(server.port)}/realms/one/certs`,
    });
    await assert.rejects(discover('other.example.test'));
    await assert.rejects(discover('127.0.0.1'), { code: 'discovery_private_host' });
  });

  test.each(['idp.example', 'localhost', 'test', 'Keycloak.test', 'idp.test.example'])(
    'is refused outside the reserved domain .test: %s',
    async (name) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { createSafeFetch, PuniTestHostsRefused } = await import('./index');
      assert.throws(
        () => createSafeFetch({ dnsResolver, testHosts: new Map([[name, '127.0.0.1']]) }),
        PuniTestHostsRefused,
      );
    },
  );
});

/** A service that serves itself on loopback, installs the fetch as its composition does, and asks itself. */
const program = `
import { installSafeFetch } from ${JSON.stringify(index)};
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('reached') });
const dnsResolver = {
  txt: async () => ({ outcome: 'missing' }),
  resolve: async () => ({ outcome: 'found', records: ['127.0.0.1'] }),
};
const testHosts = new Map([['${host}', '127.0.0.1']]);
installSafeFetch({ dnsResolver, ...(process.argv.includes('--test-hosts') ? { testHosts } : {}) });
console.log('started');
const answer = fetch('http://${host}:' + server.port + '/').then((response) => response.text());
console.log(await answer.catch((cause) => cause.message));
server.stop(true);
`;

/** Starts the program as a file named `name`, with `settings` besides this host's. */
async function startProgram(
  name: string,
  { args = [], settings }: { args?: readonly string[]; settings: Readonly<Record<string, string>> },
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createScratchDirectory } = await import('./scratch-directory.test-host');
  const path = join(createScratchDirectory('outbound-program-'), name);
  await Bun.write(path, program);
  const done = Bun.spawnSync([process.execPath, path, ...args], {
    env: { ...process.env, ...settings },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString() };
}

describe('[p10] at the start of a service', () => {
  const production = { NODE_ENV: 'production' };
  /** A production whose settings claim all they can that it is a test. */
  const misconfigured = { NODE_ENV: 'test', BUN_ENV: 'test', TEST: 'true', CI: 'true' };

  test.each([production, misconfigured])(
    'test hosts are refused, so it does not start, whatever its settings: %o',
    async (settings) => {
      const { code, stdout, stderr } = await startProgram('main.ts', {
        args: ['--test-hosts'],
        settings,
      });
      expect(code).not.toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toContain('test hosts are refused: this program is neither');
    },
  );

  test.each([production, misconfigured])(
    'no setting lets it reach a host on loopback: %o',
    async (settings) => {
      const { stdout } = await startProgram('main.ts', { settings });
      expect(stdout).toBe(
        `started\na request to ${host} is refused: it is at an address that is not public\n`,
      );
    },
  );

  test('a program a test starts has them, and connects past a proxy its settings name', async () => {
    const proxy = { HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '' };
    const { stdout } = await startProgram('service.test-host.ts', {
      args: ['--test-hosts'],
      settings: { ...proxy, http_proxy: proxy.HTTP_PROXY, no_proxy: '' },
    });
    expect(stdout).toBe('started\nreached\n');
  });
});
