import { expect, spyOn, test } from 'bun:test';
import { Elysia } from 'elysia';

test('[p20] what fails inside is logged and answered by name, without its text', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createHttpApp } = await import('./http-app');
  const fail = () => Promise.reject(new Error('hunter2 broke'));
  const http = createHttpApp({
    authPath: '/api/auth',
    answerAuthRequest: fail,
    judgeCaller: (headers) => ({ headers, ip: '192.0.2.1' }),
    countOwnRequest: () => Promise.resolve(undefined),
    readStore: fail,
    ownRoutes: new Elysia().post('/own', fail),
  });
  const log = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const answers = [
      ['GET', '/api/auth/get-session', 500, 'internal-error'],
      ['GET', '/ready', 503, 'not-ready'],
      ['POST', '/own', 500, 'internal-error'],
      ['GET', '/nowhere', 404, 'not-found'],
    ] as const;
    for (const [method, path, status, error] of answers) {
      const answer = await http.handle(new Request(`http://auth.example.test${path}`, { method }));
      const body = await answer.text();
      expect([path, answer.status, JSON.parse(body)]).toEqual([
        path,
        status,
        { error, error_description: expect.any(String) as string },
      ]);
      expect(body).not.toContain('hunter2');
    }
    expect(log.mock.calls.map(([line]: unknown[]) => line)).toEqual([
      'auth: a request failed: hunter2 broke',
      'auth: not ready: hunter2 broke',
      'auth: a request failed: hunter2 broke',
    ]);
  } finally {
    log.mockRestore();
  }
});

test('[p10] a limited request of better-auth or of an own route is answered in one shape, with when to come again', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createHttpApp } = await import('./http-app');
  const counted: [string, string][] = [];
  const http = createHttpApp({
    authPath: '/api/auth',
    answerAuthRequest: () =>
      Promise.resolve(
        Response.json(
          { message: 'Too many requests.' },
          {
            status: 429,
            headers: { 'X-Retry-After': '7' },
          },
        ),
      ),
    judgeCaller: (headers) => ({ headers, ip: '192.0.2.1' }),
    countOwnRequest: (route, ip) => {
      counted.push([route, ip]);
      return Promise.resolve(route === '/own' ? 9 : undefined);
    },
    readStore: () => Promise.resolve(),
    ownRoutes: new Elysia().post('/own', () => 'answered').post('/free', () => 'answered'),
  });
  const send = (path: string) =>
    http.handle(new Request(`http://auth.example.test${path}`, { method: 'POST' }));
  const shapeOf = async (answer: Response) => ({
    status: answer.status,
    retryAfter: answer.headers.get('x-retry-after'),
    body: await answer.json(),
  });
  const body = { error: 'rate-limited', error_description: expect.any(String) as string };
  expect(await shapeOf(await send('/api/auth/sign-in/email'))).toEqual({
    status: 429,
    retryAfter: '7',
    body,
  });
  expect(await shapeOf(await send('/own'))).toEqual({ status: 429, retryAfter: '9', body });
  expect(await (await send('/free')).text()).toBe('answered');
  expect(counted).toEqual([
    ['/own', '192.0.2.1'],
    ['/free', '192.0.2.1'],
  ]);
});
