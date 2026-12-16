import { afterEach, describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { PuniDnsAnswer, PuniDnsResolver } from '@puni-monorepo/user-platform-ports';

/** Written by its octets, since the repository keeps no server's address in its text. */
const ipv4 = (...octets: readonly [number, number, number, number]) => octets.join('.');
const publicAddress = ipv4(93, 184, 216, 34);
const otherPublicAddress = ipv4(93, 184, 216, 35);
const publicIpv6Address = '2606:4700::1111';
const metadataAddress = ipv4(169, 254, 169, 254);

type Answers = readonly (readonly string[] | Error)[];

/** Answers each lookup of a host with its next answer, then repeats the last; counts them. */
function createResolver(hosts: Readonly<Record<string, Answers>>) {
  const lookups: string[] = [];
  const dnsResolver: PuniDnsResolver = {
    txt: () => Promise.resolve({ outcome: 'missing' }),
    resolve(host): Promise<PuniDnsAnswer> {
      const answers = hosts[host] ?? [];
      const answer = answers[lookups.filter((name) => name === host).length] ?? answers.at(-1);
      lookups.push(host);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(
        answer === undefined ? { outcome: 'missing' } : { outcome: 'found', records: answer },
      );
    },
  };
  return { dnsResolver, lookups };
}

interface Sent {
  readonly url: string;
  readonly init: BunFetchRequestInit;
}

/** Records what would be sent to which address, and answers with `responses` in their order. */
function createTransport(responses: readonly (Response | Error)[] = []) {
  const sent: Sent[] = [];
  const transport = (url: URL, init: BunFetchRequestInit): Promise<Response> => {
    const answer = responses[sent.length] ?? new Response('reached');
    sent.push({ url: url.href, init: { ...init, headers: new Headers(init.headers) } });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { transport, sent };
}

const redirectTo = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });

async function createFetch(
  hosts: Readonly<Record<string, Answers>>,
  responses?: readonly (Response | Error)[],
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSafeFetch } = await import('./index');
  const { dnsResolver, lookups } = createResolver(hosts);
  const { transport, sent } = createTransport(responses);
  const outbound = createSafeFetch({ dnsResolver, transport });
  const fetch = (url: URL, init?: BunFetchRequestInit) => outbound.fetch(url, init);
  return { fetch, lookups, sent };
}

/** The message of the refusal `request` ends in; fails when it ends in anything else. */
async function readRefusal(request: Promise<Response>): Promise<string> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniOutboundRefused } = await import('./index');
  try {
    await request;
  } catch (cause) {
    assert.ok(cause instanceof PuniOutboundRefused, String(cause));
    return cause.message;
  }
  return assert.fail('the request was sent');
}

const uninstalls: (() => void)[] = [];
afterEach(() => {
  for (const uninstall of uninstalls.splice(0).reverse()) uninstall();
});

const unsafeAddresses = [
  ['loopback', '127.0.0.1'],
  ['unspecified', '0.0.0.0'],
  ['private', ipv4(10, 0, 0, 7)],
  ['private', ipv4(172, 31, 0, 7)],
  ['private', ipv4(192, 168, 1, 7)],
  ['shared', ipv4(100, 64, 0, 7)],
  ['link-local', metadataAddress],
  ['benchmarking', ipv4(198, 19, 0, 7)],
  ['multicast', ipv4(224, 0, 0, 7)],
  ['reserved', ipv4(240, 0, 0, 7)],
  ['IPv6 loopback', '::1'],
  ['IPv6 unspecified', '::'],
  ['IPv6 unique local', 'fd00::7'],
  ['IPv6 link-local', 'fe80::7'],
  ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
  ['NAT64 of a private address', '64:ff9b::a00:7'],
  ['6to4 of a private address', '2002:a00:7::1'],
  ['Teredo', '2001::7'],
] as const;

describe('[p10] an address that is not public', () => {
  test.each(unsafeAddresses)('is refused in the URL: %s, %s', async (_kind, address) => {
    const { fetch, lookups, sent } = await createFetch({});
    const host = address.includes(':') ? `[${address}]` : address;
    expect(await readRefusal(fetch(new URL(`https://${host}/jwks`)))).toContain(
      'at an address that is not public',
    );
    expect({ lookups, sent }).toEqual({ lookups: [], sent: [] });
  });

  test.each(unsafeAddresses)('is refused behind a name: %s, %s', async (_kind, address) => {
    const { fetch, sent } = await createFetch({ 'idp.example': [[address]] });
    const refusal = await readRefusal(fetch(new URL('https://idp.example/jwks?token=secret')));
    expect(refusal).toBe(
      'a request to idp.example is refused: it is at an address that is not public',
    );
    expect(sent).toEqual([]);
  });

  test('is refused where the name has a public address too', async () => {
    const { fetch, sent } = await createFetch({ 'idp.example': [[publicAddress, '127.0.0.1']] });
    await readRefusal(fetch(new URL('https://idp.example/')));
    expect(sent).toEqual([]);
  });

  test.each(['http://2130706433/', 'http://0x7f.1/', 'http://127.1/', 'http://127.0.0.1./'])(
    'is refused however it is written: %s',
    async (url) => {
      const { fetch, sent } = await createFetch({});
      await readRefusal(fetch(new URL(url)));
      expect(sent).toEqual([]);
    },
  );
});

describe('[p10] a lookup', () => {
  test('that fails refuses the request, with its cause', async () => {
    const failure = new Error('queryA ESERVFAIL idp.example');
    const { fetch, sent } = await createFetch({ 'idp.example': [failure] });
    await assert.rejects(fetch(new URL('https://idp.example/')), (refusal) => {
      assert.ok(refusal instanceof Error);
      expect(refusal.message).toContain('the lookup of its address failed');
      expect(refusal.cause).toBe(failure);
      return true;
    });
    expect(sent).toEqual([]);
  });

  test('that finds nothing refuses the request', async () => {
    const { fetch, sent } = await createFetch({});
    expect(await readRefusal(fetch(new URL('https://absent.example/')))).toContain(
      'it has no address',
    );
    expect(sent).toEqual([]);
  });

  test('is given up when the request is aborted', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createSafeFetch } = await import('./index');
    const never = new Promise<PuniDnsAnswer>(() => undefined);
    const outbound = createSafeFetch({
      dnsResolver: { txt: () => never, resolve: () => never },
    });
    const controller = new AbortController();
    const request = outbound.fetch(new URL('https://idp.example/'), { signal: controller.signal });
    controller.abort(new Error('given up'));
    await assert.rejects(request, { message: 'given up' });
  });
});

describe('[p10] the connection', () => {
  test('goes to the checked address although the name is rebound after the check', async () => {
    const { fetch, lookups, sent } = await createFetch({
      'idp.example': [[publicAddress], ['127.0.0.1']],
    });
    const response = await fetch(new URL('https://idp.example:8443/jwks?page=1'));
    expect(sent.map(({ url }) => url)).toEqual([`https://${publicAddress}:8443/jwks?page=1`]);
    expect(lookups).toEqual(['idp.example']);
    expect(new Headers(sent[0]?.init.headers).get('host')).toBe('idp.example:8443');
    expect(sent[0]?.init).toMatchObject({
      tls: { serverName: 'idp.example' },
      keepalive: false,
      proxy: false,
      redirect: 'manual',
    });
    expect(response.url).toBe('https://idp.example:8443/jwks?page=1');
    expect(response.redirected).toBe(false);

    await readRefusal(fetch(new URL('https://idp.example:8443/jwks')));
    expect(sent).toHaveLength(1);
  });

  test('tries the next checked address only where one takes no connection', async () => {
    const unreachable = Object.assign(new TypeError('unreachable'), { code: 'ENETUNREACH' });
    const hosts = { 'idp.example': [[publicIpv6Address, publicAddress]] };
    const { fetch, sent } = await createFetch(hosts, [unreachable]);
    await fetch(new URL('https://idp.example/'));
    expect(sent.map(({ url }) => url)).toEqual([
      `https://[${publicIpv6Address}]/`,
      `https://${publicAddress}/`,
    ]);

    const reset = Object.assign(new TypeError('reset'), { code: 'ECONNRESET' });
    const afterReset = await createFetch(hosts, [reset]);
    await assert.rejects(afterReset.fetch(new URL('https://idp.example/')), reset);
    expect(afterReset.sent).toHaveLength(1);

    const afterNone = await createFetch(hosts, [unreachable, unreachable]);
    await assert.rejects(afterNone.fetch(new URL('https://idp.example/')), unreachable);
  });

  test.each<BunFetchRequestInit>([{ unix: '/run/some.sock' }, { proxy: 'http://proxy.example' }])(
    'is never the caller’s own: %o',
    async (init) => {
      const { fetch, sent } = await createFetch({ 'idp.example': [[publicAddress]] });
      expect(await readRefusal(fetch(new URL('https://idp.example/'), init))).toContain(
        'would pass by the checked address',
      );
      expect(sent).toEqual([]);
    },
  );

  test.each(['file:///etc/hostname', 'data:,text', 'blob:nodedata:1'])(
    'is refused for a URL that is not http or https: %s',
    async (url) => {
      const { fetch, sent } = await createFetch({});
      expect(await readRefusal(fetch(new URL(url)))).toContain('is neither http: nor https:');
      expect(sent).toEqual([]);
    },
  );
});

describe('[p10] a redirect', () => {
  const hosts = {
    'idp.example': [[publicAddress]],
    'other.example': [[otherPublicAddress]],
    'private.example': [['127.0.0.1']],
  };

  test.each([
    `https://${metadataAddress}/latest/meta-data`,
    'https://private.example/',
    'https://[::1]/',
    'https://absent.example/',
    'file:///etc/hostname',
    'http://other.example/',
    'https://',
  ])('to %s is refused and not followed', async (location) => {
    const { fetch, sent } = await createFetch(hosts, [redirectTo(location)]);
    await readRefusal(fetch(new URL('https://idp.example/')));
    expect(sent).toHaveLength(1);
  });

  test('back to its own host is looked up again, so a rebound name is refused', async () => {
    const { fetch, sent } = await createFetch({ 'idp.example': [[publicAddress], ['127.0.0.1']] }, [
      redirectTo('/next'),
    ]);
    await readRefusal(fetch(new URL('https://idp.example/')));
    expect(sent).toHaveLength(1);
  });

  test('to a public host is followed at its checked address, without the credentials', async () => {
    const { fetch, sent } = await createFetch(hosts, [
      redirectTo('/same'),
      redirectTo('https://other.example/next'),
    ]);
    const response = await fetch(new URL('https://idp.example/'), {
      headers: { authorization: 'Bearer token', cookie: 'a=b', accept: 'application/json' },
    });
    expect(sent.map(({ url }) => url)).toEqual([
      `https://${publicAddress}/`,
      `https://${publicAddress}/same`,
      `https://${otherPublicAddress}/next`,
    ]);
    const headers = sent.map(({ init }) => Object.fromEntries(new Headers(init.headers)));
    expect(headers[1]).toEqual({
      accept: 'application/json',
      authorization: 'Bearer token',
      cookie: 'a=b',
      host: 'idp.example',
    });
    expect(headers[2]).toEqual({ accept: 'application/json', host: 'other.example' });
    expect(sent[2]?.init.tls).toMatchObject({ serverName: 'other.example' });
    expect(response.url).toBe('https://other.example/next');
    expect(response.redirected).toBe(true);
  });

  test.each([
    [302, 'GET', null],
    [303, 'GET', null],
    [307, 'POST', 'grant_type=code'],
    [308, 'POST', 'grant_type=code'],
  ] as const)('of status %d repeats a POST as %s', async (status, method, body) => {
    const { fetch, sent } = await createFetch(hosts, [redirectTo('/next', status)]);
    await fetch(new URL('https://idp.example/token'), {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'code' }),
    });
    const repeated = sent[1]?.init;
    assert.ok(repeated !== undefined);
    expect(repeated.method).toBe(method);
    expect(new Headers(repeated.headers).has('content-type')).toBe(body !== null);
    expect(
      repeated.body instanceof ArrayBuffer ? Buffer.from(repeated.body).toString() : repeated.body,
    ).toBe(body);
  });

  test('is handed to a caller that asks for it, and refused for one that allows none', async () => {
    const manual = await createFetch(hosts, [redirectTo('https://private.example/')]);
    const response = await manual.fetch(new URL('https://idp.example/'), { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://private.example/');

    const none = await createFetch(hosts, [redirectTo('https://other.example/')]);
    await readRefusal(none.fetch(new URL('https://idp.example/'), { redirect: 'error' }));
    expect([manual.sent.length, none.sent.length]).toEqual([1, 1]);
  });

  test('that never ends is refused after 20', async () => {
    const { fetch, sent } = await createFetch(
      hosts,
      Array.from({ length: 30 }, () => redirectTo('/again')),
    );
    expect(await readRefusal(fetch(new URL('https://idp.example/')))).toContain('20 redirects');
    expect(sent).toHaveLength(21);
  });
});

/** Runs openssl in `directory`; fails with what it said. */
function runOpenssl(directory: string, ...args: readonly string[]): void {
  const done = Bun.spawnSync(['openssl', ...args], { cwd: directory, stderr: 'pipe' });
  if (done.exitCode !== 0) throw new Error(`openssl failed: ${done.stderr.toString()}`);
}

/** A certificate that signs itself, for `host` alone. */
async function createCertificate(host: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createScratchDirectory } = await import('./scratch-directory.test-host');
  const directory = createScratchDirectory('outbound-certificate-');
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'];
  const names = ['-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`];
  runOpenssl(directory, ...request, ...names, '-keyout', 'key.pem', '-out', 'certificate.pem');
  return {
    certificate: await Bun.file(join(directory, 'certificate.pem')).text(),
    key: await Bun.file(join(directory, 'key.pem')).text(),
  };
}

describe('[p10] on Bun, a connection pinned to an address', () => {
  const host = 'idp.example.test';
  const testHosts = new Map([
    [host, '127.0.0.1'],
    ['other.example.test', '127.0.0.1'],
  ]);
  const { dnsResolver } = createResolver({});

  test('proves the certificate of the host it is for, and refuses another host’s', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createSafeFetch } = await import('./index');
    const { certificate, key } = await createCertificate(host);
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls: { cert: certificate, key },
      fetch: (request) => new Response(request.headers.get('host')),
    });
    const outbound = createSafeFetch({ dnsResolver, testHosts });
    const init: BunFetchRequestInit = { tls: { ca: certificate } };
    const port = String(server.port);
    const response = await outbound.fetch(new URL(`https://${host}:${port}/`), init);
    expect(await response.text()).toBe(`${host}:${port}`);
    await assert.rejects(outbound.fetch(new URL(`https://other.example.test:${port}/`), init), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    await assert.rejects(outbound.fetch(new URL(`https://${host}:${port}/`)));
  });

  test('is every fetch of the process once installed, until it is put back', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { installSafeFetch } = await import('./index');
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) =>
        Response.json({ method: request.method, body: await request.text() }),
    });
    const port = String(server.port);
    const original = globalThis.fetch;
    const uninstall = installSafeFetch({ dnsResolver, testHosts });
    uninstalls.push(uninstall);
    const url = `http://${host}:${port}/token`;
    const init = { method: 'POST', body: 'code=1' };
    for (const given of [url, new URL(url)]) {
      expect(await (await fetch(given, init)).json()).toEqual({ method: 'POST', body: 'code=1' });
    }
    expect(await (await fetch(new Request(url, init))).json()).toEqual({
      method: 'POST',
      body: 'code=1',
    });
    await readRefusal(fetch(`http://127.0.0.1:${port}/`));
    await readRefusal(fetch(`http://localhost:${port}/`));
    uninstall();
    expect(globalThis.fetch).toBe(original);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  test('a host added to the map after the fetch was made is not a test host', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createSafeFetch, installSafeFetch } = await import('./index');
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('reached'),
    });
    const port = String(server.port);
    const given = new Map([[host, '127.0.0.1']]);
    const outbound = createSafeFetch({ dnsResolver, testHosts: given });
    uninstalls.push(installSafeFetch({ dnsResolver, testHosts: given }));
    // The second is no name under .test, which the check would have refused.
    const late = ['late.example.test', 'late.example'];
    for (const name of late) given.set(name, '127.0.0.1');
    given.delete(host);
    for (const name of late) {
      const url = `http://${name}:${port}/`;
      expect(await readRefusal(outbound.fetch(new URL(url)))).toContain('it has no address');
      expect(await readRefusal(fetch(url))).toContain('it has no address');
    }
    const checked = `http://${host}:${port}/`;
    expect(await (await outbound.fetch(new URL(checked))).text()).toBe('reached');
    expect(await (await fetch(checked)).text()).toBe('reached');
  });

  test('a map of test hosts put on the options after the fetch was made is not read', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createSafeFetch, installSafeFetch } = await import('./index');
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('reached'),
    });
    const url = `http://${host}:${String(server.port)}/`;
    const given: { dnsResolver: PuniDnsResolver; testHosts?: ReadonlyMap<string, string> } = {
      dnsResolver,
    };
    const outbound = createSafeFetch(given);
    uninstalls.push(installSafeFetch(given));
    given.testHosts = new Map([[host, '127.0.0.1']]);
    expect(await readRefusal(outbound.fetch(new URL(url)))).toContain('it has no address');
    expect(await readRefusal(fetch(url))).toContain('it has no address');
  });
});
