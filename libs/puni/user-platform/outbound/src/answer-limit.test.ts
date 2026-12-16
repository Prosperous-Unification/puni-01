import { describe, expect, onTestFinished, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { gzipSync } from 'node:zlib';

const limitBytes = 1024 * 1024;
const host = 'idp.example.test';

/** A provider on loopback that answers by `answer`, and the safe fetch that reaches it as `host`. */
async function openProvider(answer: RequestListener) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSafeFetch } = await import('./index');
  const closed = Promise.withResolvers<'all was sent' | 'cut off'>();
  const server = createServer((request, response) => {
    response.on('close', () => {
      closed.resolve(response.writableFinished ? 'all was sent' : 'cut off');
    });
    answer(request, response);
  });
  const listening = Promise.withResolvers<undefined>();
  server.listen(0, '127.0.0.1', () => {
    listening.resolve(undefined);
  });
  await listening.promise;
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('it listens on no port');
  const outbound = createSafeFetch({
    dnsResolver: {
      txt: () => Promise.resolve({ outcome: 'missing' }),
      resolve: () => Promise.resolve({ outcome: 'missing' }),
    },
    testHosts: new Map([[host, '127.0.0.1']]),
  });
  const url = new URL(`http://${host}:${String(address.port)}/document`);
  return {
    url,
    closed: closed.promise,
    ask: (init?: RequestInit) => outbound.fetch(url, init),
  };
}

async function refuseAsTooLong(answer: Promise<Response>): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniAnswerTooLong } = await import('./failures');
  await rejects(
    answer,
    (failure: Error) =>
      failure instanceof PuniAnswerTooLong &&
      failure.message ===
        `the answer of ${host} is cut off: it is more than ${String(limitBytes)} bytes, unpacked`,
  );
}

describe('[p10] an answer to the safe fetch', () => {
  test('that does not end is cut off by name, and its sender sees the connection close', async () => {
    const { ask, closed } = await openProvider((_request, response) => {
      const sending = setInterval(() => response.write(Buffer.alloc(64 * 1024, 'a')), 1);
      response.on('close', () => {
        clearInterval(sending);
      });
    });
    await refuseAsTooLong(ask());
    expect(await closed).toBe('cut off');
  });

  test('that is long only once unpacked is cut off by name, and its connection closed', async () => {
    const packed = gzipSync(Buffer.alloc(64 * limitBytes));
    expect(packed.length).toBeLessThan(limitBytes);
    const { ask, closed } = await openProvider((_request, response) => {
      response.setHeader('content-encoding', 'gzip');
      // The last byte is never sent, so only the reader ends the connection.
      response.write(packed.subarray(0, -1));
    });
    await refuseAsTooLong(ask());
    expect(await closed).toBe('cut off');
  });

  test.each([
    ['plain', (body: Buffer) => body, undefined],
    ['packed', gzipSync, 'gzip'],
  ] as const)(
    'of 1 MiB arrives whole, sent %s, and one byte more does not',
    async (_name, pack, encoding) => {
      const body = Buffer.alloc(limitBytes, 'abc');
      const serve = (sent: Buffer) =>
        openProvider((_request, response) => {
          if (encoding !== undefined) response.setHeader('content-encoding', encoding);
          response.end(pack(sent));
        });
      const whole = await serve(body);
      const received = Buffer.from(await (await whole.ask()).arrayBuffer());
      expect(received.equals(body)).toBe(true);
      await refuseAsTooLong((await serve(Buffer.concat([body, Buffer.from('d')]))).ask());
    },
  );

  test('that is short keeps its url, status and headers, every cookie among them', async () => {
    const { ask, url } = await openProvider((_request, response) => {
      response.writeHead(
        404,
        'No Such Realm',
        [
          ['content-type', 'application/json'],
          ['set-cookie', 'a=1'],
          ['set-cookie', 'b=2'],
        ].flat(),
      );
      response.end('{"error":"none"}');
    });
    const answer = await ask();
    expect([answer.url, answer.redirected]).toEqual([url.href, false]);
    expect([answer.status, answer.statusText]).toEqual([404, 'No Such Realm']);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await answer.json()).toEqual({ error: 'none' });
  });

  test('that has no body arrives', async () => {
    const { ask, url } = await openProvider((_request, response) => {
      response.writeHead(204).end();
    });
    const answer = await ask({ method: 'HEAD' });
    expect([answer.status, answer.url, await answer.text()]).toEqual([204, url.href, '']);
  });

  test('is cut off too for a library that asks by the global fetch', async () => {
    const { url } = await openProvider((_request, response) => {
      response.end(Buffer.alloc(limitBytes + 1));
    });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { installSafeFetch } = await import('./index');
    onTestFinished(
      installSafeFetch({
        dnsResolver: {
          txt: () => Promise.resolve({ outcome: 'missing' }),
          resolve: () => Promise.resolve({ outcome: 'missing' }),
        },
        testHosts: new Map([[host, '127.0.0.1']]),
      }),
    );
    await refuseAsTooLong(fetch(url));
  });
});

// Hosted qualification range fixture.
