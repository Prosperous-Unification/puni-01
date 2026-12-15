import { expect, test } from 'bun:test';

test('[p10] a domain claim names one domain, in lower case, short enough for its challenge name', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readDomainClaimRequest } = await import('./index');
  expect(readDomainClaimRequest({ domain: 'Acme.Example', more: 1 })).toEqual({
    value: { domain: 'acme.example' },
  });
  expect(readDomainClaimRequest({ domain: 'not a domain' }).problem).toContain('domain must be');
  const long = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example`;
  expect(readDomainClaimRequest({ domain: long }).problem).toContain('at most 237');
  expect(readDomainClaimRequest(undefined).problem).toBeDefined();
});
