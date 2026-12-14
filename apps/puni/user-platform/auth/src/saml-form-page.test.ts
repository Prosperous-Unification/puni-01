import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';

test.each([
  ['https://fe.example.test', 'https://fe.example.test'],
  ['http://fe.example.test:3000', 'http://fe.example.test:3000'],
  ['https://*.example.test', 'https://*.example.test'],
  ['*.example.test', '*.example.test'],
  ['https://app-*.example.test', 'https://*.example.test'],
  ['app-?.example.test', '*.example.test'],
  ['https://*.eu.*.example.test:30??', 'https://*.example.test:*'],
  ['http://127.0.0.1:*', 'http://127.0.0.1:*'],
  ['localhost:*', 'localhost:*'],
  ['https://*.localhost', 'https://*.localhost'],
  ['myapp://', 'myapp:'],
  ['myapp:/signed-in', 'myapp:'],
  ['myapp://app-*.example.test/in', 'myapp://*.example.test'],
  ['exp://192.168.*.*:*/*', 'exp:'],
])('[p20] a policy names the trusted origin %s as %s', async (origin, source) => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { formActionSourceOf } = await import('./saml-form-page');
  expect(formActionSourceOf(origin)).toBe(source);
});

test.each([
  '*',
  'https://',
  'https://*',
  'https://*:3000',
  'https://example.*',
  'https://*example.test',
  'http*://app.example.test',
  'http://192.168.*.*',
  'http://10.*.0.1',
  'http://[::1]:3000',
  "https://x.example; script-src 'unsafe-inline'",
])('[p20] no policy names the trusted origin %s, so it is refused by name', async (origin) => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { formActionSourceOf } = await import('./saml-form-page');
  throws(
    () => formActionSourceOf(origin),
    ({ message }: Error) => message.startsWith(`the trusted origin ${origin} cannot be named`),
  );
});
