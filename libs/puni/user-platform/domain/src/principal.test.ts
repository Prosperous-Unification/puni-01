import { describe, expect, test } from 'bun:test';
import type { PuniPrincipalKind, PuniSubProfile } from './index';

describe('[p10] principal kinds', () => {
  const kinds: readonly (readonly [PuniPrincipalKind, PuniSubProfile])[] = [
    ['user', 'user'],
    ['ai_agent', 'ai_agent'],
  ];

  test.each(kinds)('%s is a kind whose tokens carry the sub_profile %s', async (kind, profile) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { principalKindOf, subProfileOf } = await import('./index');
    expect(principalKindOf(kind)).toEqual({ value: kind });
    expect(subProfileOf(kind)).toBe(profile);
  });

  test('the reserved kind service is refused, saying so', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { principalKindOf } = await import('./index');
    expect(principalKindOf('service')).toEqual({
      problem: 'the principal kind service is reserved',
    });
  });

  test.each(['robot', '', 'User', 'toString', '__proto__'])(
    'the unknown kind %p is refused by name',
    async (name) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { principalKindOf } = await import('./index');
      expect(principalKindOf(name)).toEqual({
        problem: `unknown principal kind "${name}"; known: user, ai_agent`,
      });
    },
  );
});
