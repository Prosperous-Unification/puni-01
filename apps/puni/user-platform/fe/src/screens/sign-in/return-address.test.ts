import { describe, expect, test } from 'bun:test';

const origin = 'http://localhost:3001';

describe('[p10] the address a sign-in comes back to', () => {
  test("is the one it was given on the fe's own origin, with its query", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { returnAddressOf, signInAddressOf } = await import('./return-address');

    const given = signInAddressOf('/device?code=ABCD-EFGH');
    expect(returnAddressOf(new URL(given, origin).search, origin)).toEqual({
      address: `${origin}/device?code=ABCD-EFGH`,
      isRefused: false,
    });
    expect(returnAddressOf(`?returnTo=${encodeURIComponent(`${origin}/account`)}`, origin)).toEqual(
      { address: `${origin}/account`, isRefused: false },
    );
    expect(returnAddressOf('', origin)).toEqual({ address: `${origin}/`, isRefused: false });
  });

  test('is the start page, refused, where it was given an address of any other origin', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { returnAddressOf, signInAddressOf } = await import('./return-address');
    const foreign = [
      'https://elsewhere.example/account',
      '//elsewhere.example/account',
      '/\\elsewhere.example',
      'javascript:alert(1)',
      'http://localhost:3002/',
      'https://localhost:3001/',
    ];

    for (const address of foreign) {
      const { search } = new URL(signInAddressOf(address), origin);
      expect([address, returnAddressOf(search, origin)]).toEqual([
        address,
        { address: `${origin}/`, isRefused: true },
      ]);
    }
  });
});
