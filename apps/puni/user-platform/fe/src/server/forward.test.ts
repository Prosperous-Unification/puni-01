import { describe, expect, onTestFinished, test } from 'bun:test';
import { gzipSync } from 'node:zlib';

interface ReceivedRequest {
  readonly method: string;
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const compressed = gzipSync('auth answered this compressed');

/** Stands in for auth: records each request and answers by its path. */
function startStandIn() {
  const received: ReceivedRequest[] = [];
  const standIn = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      received.push({
        method: request.method,
        address: `${pathname}${search}`,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      if (pathname === '/redirected') {
        return new Response(null, {
          status: 302,
          headers: [
            ['location', '/sign-in?from=auth'],
            ['set-cookie', 'state=s1; Path=/; HttpOnly'],
          ],
        });
      }
      if (pathname === '/compressed') {
        return new Response(compressed, {
          headers: { 'content-encoding': 'gzip', 'content-type': 'text/plain' },
        });
      }
      return new Response('answered by auth', {
        status: 201,
        headers: [
          ['set-cookie', 'session=one; Path=/; HttpOnly; SameSite=Lax'],
          ['set-cookie', 'other=two; Path=/'],
          ['x-auth-answer', 'kept'],
        ],
      });
    },
  });
  onTestFinished(() => standIn.stop(true));
  return { received, authOrigin: standIn.url.origin };
}

const bundle = {
  page: '<!doctype html><html><head></head><body>the page</body></html>',
  assets: new Map([['/_fe/app-1.js', new Blob(['the script'], { type: 'text/javascript' })]]),
};

/** The fe's server over the stand-in, with the pages of `bundle` or, if `watch` is given, its reloads. */
async function startFe(watch?: (listener: () => void) => () => void) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { serveFe } = await import('./server');
  const standIn = startStandIn();
  const pages = watch === undefined ? { current: () => bundle } : { current: () => bundle, watch };
  const fe = serveFe({ port: 0, authOrigin: standIn.authOrigin, pages });
  onTestFinished(() => fe.stop(true));
  const origin = fe.url.origin;
  const send = (address: string, init: BunFetchRequestInit = {}) =>
    fetch(`${origin}${address}`, { redirect: 'manual', ...init });
  return { ...standIn, origin, send };
}

describe("[p10] the fe's server", () => {
  test('answers a GET or HEAD of a page of router.ts, or of its own asset, without auth', async () => {
    const { received, send } = await startFe();

    for (const address of ['/', '/sign-in', '/sign-in?redirect=%2F']) {
      const answer = await send(address);
      expect([address, answer.status, await answer.text()]).toEqual([address, 200, bundle.page]);
      expect(answer.headers.get('content-type')).toStartWith('text/html');
    }
    const head = await send('/sign-in', { method: 'HEAD' });
    expect(head.status).toBe(200);
    const asset = await send('/_fe/app-1.js');
    expect([asset.status, await asset.text()]).toEqual([200, 'the script']);
    expect(asset.headers.get('content-type')).toStartWith('text/javascript');
    expect(received).toEqual([]);
  });

  test('forwards every other request to auth: another method, path or asset', async () => {
    const { received, send } = await startFe();

    const asked = [
      ['POST', '/sign-in'],
      ['PUT', '/'],
      ['GET', '/api/auth/get-session'],
      ['GET', '/.well-known/oauth-authorization-server'],
      ['GET', '/sign-in/email'],
      ['GET', '/_fe/missing.js'],
      ['DELETE', '/_fe/app-1.js'],
      ['HEAD', '/api/auth/ok'],
    ] as const;
    for (const [method, address] of asked) {
      const answer = await send(address, { method });
      expect([method, address, answer.status]).toEqual([method, address, 201]);
    }
    expect(received.map(({ method, address }) => [method, address])).toEqual(
      asked.map(([method, address]) => [method, address]),
    );
  });

  test("passes method, query, Host, Origin, cookies and body on, and auth's answer back, unchanged", async () => {
    const { received, origin, send } = await startFe();
    const body = JSON.stringify({ email: 'ada@people.example', password: 'generated' });

    const answer = await send('/api/auth/sign-in/email?client=fe&x=%2F', {
      method: 'POST',
      body,
      headers: {
        origin,
        cookie: 'session=zero; other=one',
        'content-type': 'application/json',
        'x-custom': 'as sent',
      },
    });

    const [request] = received;
    expect(request?.method).toBe('POST');
    expect(request?.address).toBe('/api/auth/sign-in/email?client=fe&x=%2F');
    expect(request?.body).toBe(body);
    expect(request?.headers).toMatchObject({
      host: new URL(origin).host,
      origin,
      cookie: 'session=zero; other=one',
      'content-type': 'application/json',
      'x-custom': 'as sent',
    });
    expect(answer.status).toBe(201);
    expect(answer.headers.getSetCookie()).toEqual([
      'session=one; Path=/; HttpOnly; SameSite=Lax',
      'other=two; Path=/',
    ]);
    expect(answer.headers.get('x-auth-answer')).toBe('kept');
    expect(await answer.text()).toBe('answered by auth');
  });

  test('follows no redirect of auth and unpacks no answer, passing each on as auth gave it', async () => {
    const { received, send } = await startFe();

    const redirect = await send('/redirected');
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/sign-in?from=auth');
    expect(redirect.headers.getSetCookie()).toEqual(['state=s1; Path=/; HttpOnly']);
    expect(received.map(({ address }) => address)).toEqual(['/redirected']);

    const packed = await send('/compressed', {
      headers: { 'accept-encoding': 'gzip' },
      decompress: false,
    });
    expect(packed.headers.get('content-encoding')).toBe('gzip');
    expect(new Uint8Array(await packed.arrayBuffer())).toEqual(new Uint8Array(compressed));
  });

  test('adds the address it was called from at the end of X-Forwarded-For, after what the client sent', async () => {
    const { received, send } = await startFe();
    const caller = /^(?:::1|(?:::ffff:)?127\.0\.0\.1)$/u;

    await send('/api/auth/ok');
    await send('/api/auth/ok', { headers: { 'x-forwarded-for': '203.0.113.7' } });
    await send('/api/auth/ok', {
      headers: [
        ['x-forwarded-for', '198.51.100.1'],
        ['x-forwarded-for', '203.0.113.7, 192.0.2.9'],
      ],
    });

    const forwarded = received.map(({ headers }) => headers['x-forwarded-for']?.split(', '));
    expect(forwarded.map((addresses) => addresses?.slice(0, -1))).toEqual([
      [],
      ['203.0.113.7'],
      ['198.51.100.1', '203.0.113.7', '192.0.2.9'],
    ]);
    for (const addresses of forwarded) expect(addresses?.at(-1)).toMatch(caller);
  });

  test('in development, makes each page reload when its pages change', async () => {
    const listeners = new Set<() => void>();
    const { send } = await startFe((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });

    const page = await (await send('/sign-in')).text();
    expect(page).toContain("new EventSource('/_fe/reload')");
    const reloads = await send('/_fe/reload');
    expect(reloads.headers.get('content-type')).toBe('text/event-stream');
    const reader = reloads.body?.getReader();
    const readEvent = async () => new TextDecoder().decode((await reader?.read())?.value);
    expect(await readEvent()).toBe(': watching\n\n');
    expect(listeners.size).toBe(1);
    for (const listener of listeners) listener();
    expect(await readEvent()).toBe('data: reload\n\n');
    await reader?.cancel();
  });
});
