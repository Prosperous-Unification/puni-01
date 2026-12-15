import { describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';
import { createSafeFetch } from '@puni-monorepo/user-platform-outbound';

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./public-calls');
}

async function installGuard() {
  const { refusePublicCalls } = await loadLibrary();
  const guard = refusePublicCalls();
  onTestFinished(() => {
    guard.restore();
  });
  return guard;
}

/** Resolves each name to an address of the open internet. */
const publicResolver: PuniDnsResolver = {
  txt: () => Promise.resolve({ outcome: 'missing' }),
  resolve: () => Promise.resolve({ outcome: 'found', records: ['2606:4700::1111'] }),
};

describe('[p10] the transport of a safe fetch under test', () => {
  test('reaches an address of this machine, and gives back a redirect unfollowed', async () => {
    const { sendWithinMachine } = await loadLibrary();
    const guard = await installGuard();
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      routes: {
        '/out': Response.redirect('https://accounts.google.com/'),
        '/asked': async (request) => new Response(`${request.method} ${await request.text()}`),
      },
    });
    const send = { method: 'POST', body: 'sent' };
    const asked = await sendWithinMachine(new URL('/asked', server.url), send);
    expect(await asked.text()).toBe('POST sent');
    const out = await sendWithinMachine(new URL('/out', server.url), { redirect: 'follow' });
    expect([out.status, out.headers.get('location')]).toEqual([
      302,
      'https://accounts.google.com/',
    ]);
    guard.assertNone();
  });

  test.each(['https://192.0.2.1/', 'http://192.0.2.2:8080/', 'https://[2606:4700::1111]/'])(
    'refuses every other by name and has the guard record it: %s',
    async (address) => {
      const { sendWithinMachine } = await loadLibrary();
      const guard = await installGuard();
      const url = new URL(address);
      const target = `the request to ${url.host}`;
      await assert.rejects(sendWithinMachine(url, {}), { details: { target } });
      const named = { headers: { host: 'idp.puni.dev' } };
      const namedTarget = 'the request to idp.puni.dev';
      await assert.rejects(sendWithinMachine(url, named), { details: { target: namedTarget } });
      assert.throws(guard.assertNone, { details: { calls: [target, namedTarget] } });
      guard.assertNone();
    },
  );

  test('refuses the host of a service the environment names, which a fetch of a test may ask', async () => {
    const { sendWithinMachine } = await loadLibrary();
    const guard = await installGuard();
    const named = process.env['PUNI_TEST_KEYCLOAK_URL'];
    onTestFinished(() => {
      if (named === undefined) delete process.env['PUNI_TEST_KEYCLOAK_URL'];
      else process.env['PUNI_TEST_KEYCLOAK_URL'] = named;
    });
    process.env['PUNI_TEST_KEYCLOAK_URL'] = 'http://192.0.2.1:8080';
    const target = 'the request to 192.0.2.1:8080';
    await assert.rejects(sendWithinMachine(new URL('http://192.0.2.1:8080/'), {}), {
      details: { target },
    });
    assert.throws(guard.assertNone, { details: { calls: [target] } });
  });

  test('refuses also where no guard is in force', async () => {
    const { sendWithinMachine } = await loadLibrary();
    const target = 'the request to 192.0.2.1';
    await assert.rejects(sendWithinMachine(new URL('https://192.0.2.1/'), {}), {
      details: { target },
    });
  });

  test('fails the test whose safe fetch calls outside, although the code handles it', async () => {
    const { runWithoutPublicCalls, sendWithinMachine } = await loadLibrary();
    const outbound = createSafeFetch({
      dnsResolver: publicResolver,
      transport: sendWithinMachine,
    });
    const work = () => outbound.fetch(new URL('https://idp.puni.dev/')).catch(() => undefined);
    await assert.rejects(runWithoutPublicCalls(work), /the request to idp\.puni\.dev/);
  });
});
