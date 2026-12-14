import { expect, spyOn, test } from 'bun:test';

test('[p20] what fails inside is logged and answered by name, without its text', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createHttpApp } = await import('./http-app');
  const fail = () => Promise.reject(new Error('hunter2 broke'));
  const http = createHttpApp({ authPath: '/api/auth', answerAuthRequest: fail, readStore: fail });
  const log = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const answers = [
      ['/api/auth/get-session', 500, 'internal-error'],
      ['/ready', 503, 'not-ready'],
      ['/nowhere', 404, 'not-found'],
    ] as const;
    for (const [path, status, error] of answers) {
      const answer = await http.handle(new Request(`http://auth.example.test${path}`));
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
    ]);
  } finally {
    log.mockRestore();
  }
});
