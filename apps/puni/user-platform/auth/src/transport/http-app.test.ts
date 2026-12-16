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
    confineSession: () => Promise.resolve(undefined),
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
    confineSession: () => Promise.resolve(undefined),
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

test('[p10] a request its session may not ask is refused by name before its route answers, on better-auth and on own routes alike', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createHttpApp } = await import('./http-app');
  const asked: unknown[] = [];
  const http = createHttpApp({
    authPath: '/api/auth',
    answerAuthRequest: () => Promise.resolve(new Response('answered')),
    judgeCaller: (headers) => ({ headers, ip: '192.0.2.1' }),
    countOwnRequest: () => Promise.resolve(undefined),
    readStore: () => Promise.resolve(),
    confineSession: (_request, at) => {
      asked.push(at);
      return Promise.resolve(
        at.organization === 'free'
          ? undefined
          : { error: 'recovery-session-confined', error_description: 'only the recovery' },
      );
    },
    ownRoutes: new Elysia()
      .put('/organizations/:organization/session-policy', () => 'answered')
      .get('/own', () => 'answered'),
  });
  const send = async (method: string, path: string): Promise<string> => {
    const answer = await http.handle(new Request(`http://auth.example.test${path}`, { method }));
    const text = await answer.text();
    return `${String(answer.status)} ${answer.ok ? text : (JSON.parse(text) as { readonly error: string }).error}`;
  };
  const confined = '403 recovery-session-confined';
  expect(await send('POST', '/api/auth/update-user')).toBe(confined);
  expect(await send('PUT', '/organizations/org-1/session-policy')).toBe(confined);
  expect(await send('GET', '/own')).toBe(confined);
  expect(await send('PUT', '/organizations/free/session-policy')).toBe('200 answered');
  expect(asked).toEqual([
    { route: '/api/auth/*', organization: undefined },
    { route: '/organizations/:organization/session-policy', organization: 'org-1' },
    { route: '/own', organization: undefined },
    { route: '/organizations/:organization/session-policy', organization: 'free' },
  ]);
});
