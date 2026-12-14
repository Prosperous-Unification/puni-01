import { expect, test } from 'bun:test';

test('[p10] every disabled route answers 404 by each of its methods, the core ones among them', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth, readRoutes } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { disabledPaths } = await import('./better-auth');
  const { auth, send, signUp } = await openTestAuth();
  await signUp('ada@people.example');
  const routes = readRoutes(auth.api);
  for (const path of disabledPaths) {
    const methods = routes.filter((route) => route.path === path).flatMap((route) => route.methods);
    expect([path, methods.length > 0]).toEqual([path, true]);
    for (const method of methods) {
      const { status } = await send(method, path, method === 'POST' ? {} : undefined);
      expect([method, path, status]).toEqual([method, path, 404]);
    }
  }
  expect(disabledPaths).toContain('/verify-email');
  expect(disabledPaths).toContain('/reset-password');
});

test("[p10] a disabled route still answers auth's own call on the server", async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  const { auth } = await openTestAuth();
  const { issuer } = await auth.api.getOAuthServerConfig();
  expect(issuer).toBe('http://auth.example.test/api/auth');
});
