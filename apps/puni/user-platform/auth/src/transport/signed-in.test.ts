import { expect, test } from 'bun:test';
import { readSignedIn } from './signed-in';

const ownOrigin = 'http://auth.example.test';

const readSignedInOf = (method: string, headers: Readonly<Record<string, string>>) =>
  readSignedIn(new Request(`${ownOrigin}/organizations/acme/join-requests`, { method, headers }), {
    isTrusted: (address) => Promise.resolve(address === ownOrigin),
    readSession: () => Promise.resolve('ada'),
  });

test('[p10] a read a browser sends to its own origin, without an Origin header, is answered', async () => {
  for (const method of ['GET', 'HEAD']) {
    const answer = await readSignedInOf(method, { 'sec-fetch-site': 'same-origin' });
    expect([method, answer]).toEqual([method, { signedIn: 'ada' }]);
  }
});

test('[p10] a request is refused as from an untrusted origin unless its headers show it is from auth', async () => {
  const untrusted = {
    refusal: { error: 'untrusted-origin', error_description: expect.any(String) as string },
  };
  const refused = [
    ['GET', {}],
    ['GET', { 'sec-fetch-site': 'cross-site' }],
    ['GET', { 'sec-fetch-site': 'same-site' }],
    ['GET', { 'sec-fetch-site': 'none' }],
    ['GET', { origin: 'http://elsewhere.example', 'sec-fetch-site': 'same-origin' }],
    ['POST', {}],
    ['POST', { 'sec-fetch-site': 'same-origin' }],
    ['DELETE', { 'sec-fetch-site': 'same-origin' }],
    ['POST', { origin: 'http://elsewhere.example' }],
  ] as const;
  for (const [method, headers] of refused) {
    expect([method, headers, await readSignedInOf(method, headers)]).toEqual([
      method,
      headers,
      untrusted,
    ]);
  }
  for (const method of ['GET', 'POST']) {
    const trusted = await readSignedInOf(method, { origin: ownOrigin });
    expect([method, trusted]).toEqual([method, { signedIn: 'ada' }]);
  }
});
