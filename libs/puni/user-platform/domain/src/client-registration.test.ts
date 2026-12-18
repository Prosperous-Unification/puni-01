import { expect, test } from 'bun:test';

test.each([
  ['owner', true],
  ['admin', true],
  ['member', false],
  [undefined, false],
] as const)(
  '[p20] the DCR setting is set by an owner or an admin: %p',
  async (role, isPermitted) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { maySetDcrSetting } = await import('./index');
    expect(maySetDcrSetting(role)).toBe(isPermitted);
  },
);
