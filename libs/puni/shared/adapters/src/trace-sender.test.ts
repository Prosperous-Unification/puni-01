import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createTraceSender } from './trace-sender.repository';

const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
});

/** A collector on a free local port that answers `status` and keeps each request it gets. */
function serveCollector(status: number) {
  const received: { path: string; type: string | null; body: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      received.push({
        path: new URL(request.url).pathname,
        type: request.headers.get('content-type'),
        body: await request.json(),
      });
      return new Response('{}', { status });
    },
  });
  servers.push(server);
  return { endpoint: `http://127.0.0.1:${String(server.port)}`, received };
}

describe("[p30] the host's trace sender", () => {
  test('posts the body as JSON to the collector at /v1/traces', async () => {
    const collector = serveCollector(200);
    await createTraceSender().send(collector.endpoint, { resourceSpans: [] });
    expect(collector.received).toEqual([
      { path: '/v1/traces', type: 'application/json', body: { resourceSpans: [] } },
    ]);
  });

  test('a collector that refuses the body throws, naming the address and its answer', async () => {
    const collector = serveCollector(400);
    await rejects(createTraceSender().send(collector.endpoint, {}), {
      message: `the collector at ${collector.endpoint}/v1/traces did not take the spans: it answered 400`,
    });
  });

  test('a collector that cannot be reached throws, naming the address', async () => {
    const collector = serveCollector(200);
    servers.pop()?.stop();
    await rejects(createTraceSender().send(collector.endpoint, {}), (error: Error) =>
      error.message.startsWith(`the collector at ${collector.endpoint}/v1/traces`),
    );
  });
});

describe("[p10] the host's trace sender scrubs what it sends", () => {
  test('an attribute value or status message holding a credential is sent as [redacted]', async () => {
    const collector = serveCollector(200);
    const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    const span = (text: string) => ({
      name: 'step',
      attributes: [{ key: 'exception.message', value: { stringValue: `push: ${text}` } }],
      status: { code: 2, message: text },
    });

    await createTraceSender().send(collector.endpoint, { spans: [span(githubToken)] });

    expect(collector.received.map((request) => request.body)).toEqual([
      { spans: [span('[redacted]')] },
    ]);
  });
});
