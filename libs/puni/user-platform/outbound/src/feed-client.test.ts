import { describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { calculateJwkThumbprint, importJWK, jwtVerify } from 'jose';
import type { PuniFeedRecord, PuniTopic } from '@puni-monorepo/user-platform-contracts';
import type { PuniKeyHandle } from '@puni-monorepo/user-platform-ports';

const clientId = 'gateway-server';
const topic = 'org:org_acme/members' as PuniTopic;

/** A P-256 key of WebCrypto, whose signatures are already in JWS's form, and its public JWK. */
async function createKeyHandle() {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { x = '', y = '' } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = { kty: 'EC', crv: 'P-256', x, y } as const;
  const keyHandle: PuniKeyHandle = {
    alg: 'ES256',
    sign: async (bytes) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          pair.privateKey,
          new Uint8Array(bytes),
        ),
      ),
    thumbprint: () => calculateJwkThumbprint(publicJwk),
    publicJwk: () => Promise.resolve(publicJwk),
  };
  return { keyHandle, publicJwk };
}

function recordOf(sequence: number): PuniFeedRecord {
  return {
    topic,
    sequence,
    cursor: 10 + sequence,
    at: '2026-12-16T10:00:00.000Z',
    kind: 'membership-changed',
    payload: { person: 'person_bo', role: 'admin' },
  };
}

interface PuniAsked {
  readonly path: string;
  readonly form: URLSearchParams;
}

/**
 * Auth's feed on loopback, answering each path with what `answers` gives for the form it was sent,
 * and keeping what it was asked.
 */
function openFeedStandIn(
  answers: Readonly<Record<string, (form: URLSearchParams) => Response | Promise<Response>>>,
) {
  const asked: PuniAsked[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const form = new URLSearchParams(await request.text());
      asked.push({ path, form });
      return (await answers[path]?.(form)) ?? new Response('not found', { status: 404 });
    },
  });
  onTestFinished(() => server.stop(true));
  return { issuer: server.url.origin, asked };
}

/** The feed client of `issuer`, as the gateway's client. */
async function createClient(issuer: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createAuthServer, createFeedClient } = await import('./index');
  const key = await createKeyHandle();
  const authServer = createAuthServer({ issuer });
  return {
    key,
    client: createFeedClient({ issuer, authServer, clientId, clientKey: key.keyHandle }),
  };
}

const gone = () =>
  Response.json({ error: 'resume-too-old', error_description: 'pruned' }, { status: 410 });

describe("[p10] the gateway's client of auth's event feed", () => {
  test('streams the records after a cursor as they come, whole across chunks, proving itself by private_key_jwt', async () => {
    const lines = [recordOf(1), recordOf(2)]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join('');
    const auth = openFeedStandIn({
      '/api/auth/events': () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const bytes = new TextEncoder().encode(lines);
              controller.enqueue(bytes.slice(0, 25));
              controller.enqueue(bytes.slice(25));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'application/x-ndjson', 'puni-feed-after': '10' } },
        ),
    });
    const { client, key } = await createClient(auth.issuer);
    const stream = await client.streamAfter(10);
    assert(stream.outcome === 'records');
    expect(stream.after).toBe(10);
    const read: PuniFeedRecord[] = [];
    for await (const record of stream.records) read.push(record);
    expect(read).toEqual([recordOf(1), recordOf(2)]);

    const [asked] = auth.asked;
    expect(asked?.path).toBe('/api/auth/events');
    expect(asked?.form.get('after')).toBe('10');
    expect(asked?.form.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    );
    const verified = await jwtVerify(
      asked?.form.get('client_assertion') ?? '',
      await importJWK(key.publicJwk, 'ES256'),
      { issuer: clientId, subject: clientId, audience: `${auth.issuer}/api/auth/events` },
    );
    expect(typeof verified.payload.jti).toBe('string');
  });

  test("reads one topic's records after a sequence, for a resume", async () => {
    const auth = openFeedStandIn({
      '/api/auth/events/topic': () => Response.json({ events: [recordOf(3), recordOf(4)] }),
    });
    const { client } = await createClient(auth.issuer);
    const read = await client.readTopic(topic, 2);
    expect(read).toEqual({ outcome: 'events', events: [recordOf(3), recordOf(4)] });
    expect(auth.asked[0]?.form.get('topic')).toBe(topic);
    expect(auth.asked[0]?.form.get('after')).toBe('2');
  });

  test('answers resume-too-old where auth pruned past the point, for the stream and a topic read', async () => {
    const auth = openFeedStandIn({ '/api/auth/events': gone, '/api/auth/events/topic': gone });
    const { client } = await createClient(auth.issuer);
    expect(await client.streamAfter(1)).toEqual({ outcome: 'resume-too-old' });
    expect(await client.readTopic(topic, 1)).toEqual({ outcome: 'resume-too-old' });
  });

  test("throws naming auth's refusal, and a stream that is no records", async () => {
    const refusal = {
      error: 'access_denied',
      error_description: "only the gateway's client reads it",
    };
    const auth = openFeedStandIn({
      '/api/auth/events': (form) =>
        form.get('after') === '1'
          ? Response.json(refusal, { status: 403 })
          : new Response(`${JSON.stringify({ ...recordOf(1), kind: 'unknown' })}\n{"cut`, {
              headers: { 'puni-feed-after': '2' },
            }),
      '/api/auth/events/topic': () => Response.json({ records: [] }),
    });
    const { client } = await createClient(auth.issuer);
    await assert.rejects(client.streamAfter(1), /status 403, access_denied: only the gateway/u);
    const unreadable = await client.streamAfter(2);
    assert(unreadable.outcome === 'records');
    await assert.rejects(
      (async () => {
        for await (const record of unreadable.records) expect(record).toBeUndefined();
      })(),
      /event feed answer is unusable: a record is unreadable/u,
    );
    await assert.rejects(client.readTopic(topic, 0), /it names no events/u);
  });

  test('stop ends a stream that auth keeps open', async () => {
    const auth = openFeedStandIn({
      '/api/auth/events': () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`${JSON.stringify(recordOf(1))}\n`));
            },
          }),
          { headers: { 'puni-feed-after': '0' } },
        ),
    });
    const { client } = await createClient(auth.issuer);
    const stream = await client.streamAfter(0);
    assert(stream.outcome === 'records');
    const read: PuniFeedRecord[] = [];
    await assert.rejects(
      (async () => {
        for await (const record of stream.records) {
          read.push(record);
          stream.stop();
        }
      })(),
    );
    expect(read).toEqual([recordOf(1)]);
  });

  test("asks for auth's head, skips the empty line a stream opens with, and goes on from the cursor auth names", async () => {
    const auth = openFeedStandIn({
      '/api/auth/events': () =>
        new Response(`\n${JSON.stringify(recordOf(1))}\n`, {
          headers: { 'puni-feed-after': '10' },
        }),
    });
    const { client } = await createClient(auth.issuer);
    const stream = await client.streamAfter('head');
    assert(stream.outcome === 'records');
    expect(stream.after).toBe(10);
    const read: PuniFeedRecord[] = [];
    for await (const record of stream.records) read.push(record);
    expect(read).toEqual([recordOf(1)]);
    expect(auth.asked[0]?.form.get('after')).toBe('head');
  });

  test('throws where a stream names no cursor it streams after', async () => {
    const auth = openFeedStandIn({ '/api/auth/events': () => new Response('\n') });
    const { client } = await createClient(auth.issuer);
    await assert.rejects(client.streamAfter('head'), /puni-feed-after header is no cursor/u);
  });

  test("forwards a command with the socket's token as the gateway's client, and answers auth's named refusal", async () => {
    const refusal = { error: 'self-grant-required', error_description: 'no self token' };
    const auth = openFeedStandIn({
      '/api/auth/gateway/commands': (form) =>
        form.get('token') === 'token-a'
          ? Response.json({ revoked: ['grant_x'] })
          : form.get('token') === 'token-b'
            ? Response.json(refusal, { status: 403 })
            : new Response('broken', { status: 502 }),
    });
    const { client, key } = await createClient(auth.issuer);
    const asked = { command: 'revoke-delegation', grant: 'grant_x' } as const;
    expect(await client.sendCommand({ ...asked, token: 'token-a' })).toEqual({ outcome: 'done' });
    expect(await client.sendCommand({ ...asked, token: 'token-b' })).toEqual({
      outcome: 'refused',
      refusal,
    });
    await assert.rejects(
      client.sendCommand({ ...asked, token: 'token-c' }),
      /gateway command answer is unusable: it has the status 502/u,
    );
    const [first] = auth.asked;
    expect(first?.form.get('command')).toBe('revoke-delegation');
    expect(first?.form.get('grant')).toBe('grant_x');
    await jwtVerify(
      first?.form.get('client_assertion') ?? '',
      await importJWK(key.publicJwk, 'ES256'),
      { issuer: clientId, subject: clientId, audience: `${auth.issuer}/api/auth/gateway/commands` },
    );
  });
});
