import { afterEach, describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import dns from 'node:dns';
import * as dnsPromises from 'node:dns/promises';
import { once } from 'node:events';
import http from 'node:http';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';
import { createSystemDnsResolver } from '@puni-monorepo/user-platform-dns';
import { createSafeFetch, installSafeFetch } from '@puni-monorepo/user-platform-outbound';

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
});

async function installGuard() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { refusePublicCalls } = await import('./index');
  const guard = refusePublicCalls();
  restores.push(() => {
    guard.restore();
  });
  return guard;
}

const missingResolver: PuniDnsResolver = {
  txt: () => Promise.resolve({ outcome: 'missing' }),
  resolve: () => Promise.resolve({ outcome: 'missing' }),
};

const publicHosts = [
  'accounts.google.com',
  'oauth2.googleapis.com',
  'github.com',
  'api.github.com',
  'login.microsoftonline.com',
  'graph.microsoft.com',
  'dns.google',
  'cloudflare-dns.com',
];

describe('[p10] a test whose call would leave the machine', () => {
  test('fails, naming where to, although the code it tests handles the refusal', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { runSuiteAlone } = await import('./suite-runs.test-host');
    const { exitCode, report } = await runSuiteAlone(
      `
import { test } from 'bun:test';
import dns from 'node:dns/promises';
import { describeOnEachDialect, runOnEachDialect } from 'library';
const ask = (url) => fetch(url).catch(() => undefined);
describeOnEachDialect('a suite', () => {
  test('that asks Google', () => ask('https://accounts.google.com/o/oauth2/v2/auth'));
  test('that asks GitHub', () => ask('https://api.github.com/user'));
  test('that asks Microsoft', () => ask('https://login.microsoftonline.com/common/x'));
  test('that asks a public resolver', () => dns.resolveTxt('puni.dev').catch(() => undefined));
  test('that asks nothing', () => undefined);
});
test('a case that asks Google', () =>
  runOnEachDialect(() => ask('https://oauth2.googleapis.com/token')));
test('after them, nothing is refused', () => {
  if (!String(fetch).includes('[native code]')) throw new Error('the guard is still there');
});
`,
      { PUNI_TEST_DIALECT: 'sqlite' },
    );
    expect(exitCode).not.toBe(0);
    const failed = [...report.matchAll(/^\(fail\) (.+?)(?: \[.*\])?$/gmu)].map(([, name]) => name);
    expect(failed).toEqual([
      'a suite: sqlite > that asks Google',
      'a suite: sqlite > that asks GitHub',
      'a suite: sqlite > that asks Microsoft',
      'a suite: sqlite > that asks a public resolver',
      'a case that asks Google',
    ]);
    for (const target of [
      'the request to accounts.google.com',
      'the request to api.github.com',
      'the request to login.microsoftonline.com',
      'the DNS lookup of puni.dev',
      'the request to oauth2.googleapis.com',
    ]) {
      expect(report).toContain(`called outside this machine, which was refused: ${target}`);
    }
  });

  test.each(publicHosts)('is refused the request: %s', async (host) => {
    const guard = await installGuard();
    await assert.rejects(
      fetch(`https://${host}/`),
      new RegExp(`the request to ${host} is refused`),
    );
    await assert.rejects(fetch(new Request(`https://${host}/`, { method: 'POST', body: 'x' })));
    assert.throws(
      () => {
        guard.assertNone();
      },
      new RegExp(`${host}, the request to ${host}$`),
    );
    guard.assertNone();
  });

  test('is refused it under a safe fetch installed after the guard, whatever that resolves', async () => {
    const guard = await installGuard();
    restores.push(installSafeFetch({ dnsResolver: missingResolver }));
    await assert.rejects(
      fetch('https://github.com/login'),
      /the request to github\.com is refused/,
    );
    assert.throws(() => {
      guard.assertNone();
    }, /github\.com/);
  });

  test('is refused a redirect out of the machine, and follows one within it', async () => {
    const guard = await installGuard();
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      routes: {
        '/out': Response.redirect('https://accounts.google.com/'),
        '/see-other': Response.redirect('/asked', 303),
        '/again': Response.redirect('/asked', 307),
        '/asked': async (request) => new Response(`${request.method} ${await request.text()}`),
      },
    });
    const ask = (path: string, init?: RequestInit) =>
      fetch(new URL(path, server.url), { method: 'POST', body: 'sent', ...init });
    const seeOther = await ask('/see-other');
    expect([await seeOther.text(), seeOther.redirected]).toEqual(['GET ', true]);
    expect(await (await ask('/again')).text()).toBe('POST sent');
    expect((await ask('/out', { redirect: 'manual' })).status).toBe(302);
    guard.assertNone();
    await assert.rejects(ask('/out'), /the request to accounts\.google\.com is refused/);
  });

  test('is refused the lookup, however it is asked', async () => {
    const guard = await installGuard();
    const refusal = /the DNS lookup of idp\.puni\.dev is refused/;
    const name = 'idp.puni.dev';
    await assert.rejects(dns.promises.resolve4(name), refusal);
    await assert.rejects(dnsPromises.lookup(name), refusal);
    await assert.rejects(new dns.promises.Resolver().resolveTxt(name), refusal);
    await assert.rejects(
      new Promise((resolve, reject) => {
        dns.lookup(name, (failure) => {
          if (failure === null) resolve(undefined);
          else reject(failure);
        });
      }),
      refusal,
    );
    await assert.rejects(createSystemDnsResolver().txt(name), refusal);
    const outbound = createSafeFetch({ dnsResolver: createSystemDnsResolver() });
    await assert.rejects(outbound.fetch(new URL(`https://${name}/`)), /the lookup of its address/);
    await assert.rejects(once(http.get(`http://${name}/`), 'response'), refusal);
    assert.throws(() => {
      guard.assertNone();
    }, /idp\.puni\.dev/);
  });
});

describe('[p10] what stays on the machine', () => {
  test('is reached: a server of the test, by its address and its name', async () => {
    const guard = await installGuard();
    using server = Bun.serve({ port: 0, fetch: () => new Response('reached') });
    for (const host of ['127.0.0.1', 'localhost']) {
      const response = await fetch(`http://${host}:${String(server.port)}/`);
      expect(await response.text()).toBe('reached');
    }
    expect((await dnsPromises.lookup('localhost')).address).toMatch(/^(?:127\.0\.0\.1|::1)$/u);
    guard.assertNone();
  });

  test('is reached: a service its variable names', async () => {
    const guard = await installGuard();
    const named = process.env['PUNI_TEST_KEYCLOAK_URL'];
    process.env['PUNI_TEST_KEYCLOAK_URL'] = 'http://keycloak.internal:1';
    onTestFinished(() => {
      if (named === undefined) delete process.env['PUNI_TEST_KEYCLOAK_URL'];
      else process.env['PUNI_TEST_KEYCLOAK_URL'] = named;
    });
    await assert.rejects(fetch('http://keycloak.internal:1/'));
    guard.assertNone();
  });

  test('is asked: a name server of the test', async () => {
    const guard = await installGuard();
    const nameServer = createSocket('udp4');
    onTestFinished(() => void nameServer.close());
    nameServer.on('message', (query, { port, address }) => {
      const answer = Buffer.from(query);
      answer.writeUInt16BE(0x8183, 2);
      nameServer.send(answer, port, address);
    });
    nameServer.bind(0, '127.0.0.1');
    await once(nameServer, 'listening');
    const queries = new dns.promises.Resolver();
    queries.setServers([`127.0.0.1:${String(nameServer.address().port)}`]);
    await assert.rejects(queries.resolveTxt('puni.dev'), { code: 'ENOTFOUND' });
    guard.assertNone();
  });

  test('is a test host: its lookup finds nothing, and the safe fetch maps it', async () => {
    const guard = await installGuard();
    using server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('idp') });
    await assert.rejects(dnsPromises.lookup('idp.example.test'), { code: 'ENOTFOUND' });
    const testHosts = new Map([['idp.example.test', '127.0.0.1']]);
    restores.push(installSafeFetch({ dnsResolver: missingResolver, testHosts }));
    const response = await fetch(`http://idp.example.test:${String(server.port)}/`);
    expect(await response.text()).toBe('idp');
    guard.assertNone();
  });
});

describe('[p10] the guard', () => {
  test('gives back what it replaced, also where a safe fetch came and went meanwhile', async () => {
    const before = { fetch: globalThis.fetch, lookup: dnsPromises.lookup, http: dns.lookup };
    const guard = await installGuard();
    expect(globalThis.fetch).not.toBe(before.fetch);
    const uninstall = installSafeFetch({ dnsResolver: missingResolver });
    uninstall();
    guard.restore();
    restores.length = 0;
    expect({ fetch: globalThis.fetch, lookup: dnsPromises.lookup, http: dns.lookup }).toEqual(
      before,
    );
    expect(globalThis.fetch).toBe(before.fetch);
  });

  test('leaves a safe fetch that outlives it in place', async () => {
    const before = globalThis.fetch;
    const guard = await installGuard();
    const uninstall = installSafeFetch({ dnsResolver: missingResolver });
    guard.restore();
    restores.length = 0;
    await assert.rejects(fetch('https://github.com/'), /github\.com is refused: it has no address/);
    uninstall();
    globalThis.fetch = before;
  });
});
