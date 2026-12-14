import { describe, expect, test } from 'bun:test';

describe('[p20] the rules of a sign-in through an identity provider', () => {
  test.each([
    ['ada@People.Example', 'people.example'],
    ['ada@sub.people.example', 'sub.people.example'],
    ['ada@people.example@elsewhere.example', undefined],
    ['ada', undefined],
    ['@people.example', undefined],
    ['ada@', undefined],
    ['ada @people.example', undefined],
  ])('the domain of %s is %p', async (address, domain) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { emailDomainOf } = await import('./index');
    expect(emailDomainOf(address)).toBe(domain);
  });

  test.each([
    [false, [{ email_verified: true }, { email_verified: 'true' }]],
    [false, [{}, { email_verified: null }]],
    [true, [{ email_verified: false }]],
    [true, [{ email_verified: 'false' }]],
    [true, [{ email_verified: 'no' }]],
    [true, [{}, { email_verified: false }]],
    [true, [{ email_verified: true }, { email_verified: false }]],
  ])('that the address is denied is %p by the claims %j', async (isDenied, claims) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isEmailDeniedBy } = await import('./index');
    expect(isEmailDeniedBy(claims)).toBe(isDenied);
  });

  test('owners and admins manage SSO, and neither members nor strangers', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { mayManageSso } = await import('./index');
    expect((['owner', 'admin', 'member', undefined] as const).map(mayManageSso)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  test.each([
    [undefined, 'second', true],
    [undefined, undefined, true],
    [{ organization: 'first' }, 'first', true],
    [{ organization: 'first' }, 'second', false],
    [{ organization: 'first' }, undefined, false],
    [{ organization: undefined }, 'first', false],
    [{ organization: undefined }, undefined, false],
  ])('a session confined to %j may act in %p: %p', async (confinement, organization, may) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isWithinConfinement } = await import('./index');
    expect(isWithinConfinement(confinement, organization)).toBe(may);
  });
});
