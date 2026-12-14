import { expect, test } from 'bun:test';

test.each([
  ['https://fe.example.test', 'https://fe.example.test'],
  ['http://fe.example.test:3000', 'http://fe.example.test:3000'],
  ['https://*.example.test', 'https://*.example.test'],
  ['*.example.test', '*.example.test'],
  ['https://app-*.example.test', 'https:'],
  ['app-?.example.test', 'https:'],
  ['myapp://', 'myapp:'],
  ["https://x.example; script-src 'unsafe-inline'", 'https:'],
])('[p20] a policy names the trusted origin %s as %s', async (origin, source) => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { formActionSourceOf } = await import('./saml-form-page');
  expect(formActionSourceOf(origin)).toBe(source);
});
