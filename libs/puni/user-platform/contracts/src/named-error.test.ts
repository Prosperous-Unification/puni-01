import { describe, expect, test } from 'bun:test';
import type { PuniNamedErrorBody } from './index';

describe('[p10] the named-error body', () => {
  test.each(['invalid_grant', 'wrong-audience', 'unauthorized'])(
    '%s round-trips through JSON',
    async (error) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { readNamedErrorBody } = await import('./index');
      const sent: PuniNamedErrorBody = { error, error_description: 'The grant has ended.' };
      expect(readNamedErrorBody(JSON.parse(JSON.stringify(sent)))).toEqual({ value: sent });
    },
  );

  const malformed: readonly (readonly [string, unknown, string])[] = [
    ['no name', { error_description: 'Ended.' }, 'error must be'],
    [
      'prose for a name',
      { error: 'The grant ended', error_description: 'Ended.' },
      'error must be',
    ],
    ['no description', { error: 'invalid_grant' }, 'error_description must be'],
    [
      'an empty description',
      { error: 'invalid_grant', error_description: '' },
      'error_description',
    ],
    ['text in place of a body', 'invalid_grant', 'must be an object'],
    ['null', null, 'must be an object'],
  ];

  test.each(malformed)('%s is refused, saying what is wrong', async (_name, received, reason) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readNamedErrorBody } = await import('./index');
    const { value, problem } = readNamedErrorBody(received);
    expect(value).toBeUndefined();
    expect(problem).toContain(reason);
  });
});
