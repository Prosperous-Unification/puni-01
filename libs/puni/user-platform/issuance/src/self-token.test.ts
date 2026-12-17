import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniAccessTokenClaims } from '@puni-monorepo/user-platform-ports';

const now = new Date('2026-12-16T10:00:00Z');
const nowSeconds = now.getTime() / 1000;
const gateway = 'https://gw.example.test';

const selfGrant: PuniGrant = {
  id: 'grant_self',
  kind: 'self',
  organization: 'org-a',
  person: 'person-ada',
  session: 'session-1',
  scopes: [],
  targets: [],
  audience: gateway,
  depth: 0,
  asThemself: false,
  version: 2,
  expiresAt: new Date('2026-12-16T18:00:00Z'),
  idleUntil: new Date('2026-12-16T11:00:00Z'),
  state: 'active',
};

/** Mints a self token of `grant` with a signer that answers the claims it was given as JSON. */
async function mintSelfClaims(grant: PuniGrant) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { mintSelfToken } = await import('./self-token');
  const signed: PuniAccessTokenClaims[] = [];
  const minted = await mintSelfToken(
    {
      issuer: 'http://auth.example.test',
      clock: { now: () => now },
      tokenSigner: {
        sign: (claims: PuniAccessTokenClaims) => {
          signed.push(claims);
          return Promise.resolve(JSON.stringify(claims));
        },
      },
    },
    grant,
  );
  return { minted, signed };
}

describe('[p10] mintSelfToken', () => {
  test('names the person of the self grant for the audience it stands for, for five minutes', async () => {
    const { minted, signed } = await mintSelfClaims(selfGrant);
    expect(signed).toEqual([
      {
        iss: 'http://auth.example.test',
        sub: 'person-ada',
        sub_profile: 'user',
        aud: gateway,
        iat: nowSeconds,
        exp: nowSeconds + 300,
        scope: '',
        client_id: undefined,
        org_id: 'org-a',
        puni_grant: 'grant_self',
        puni_fence: 2,
        puni_family: undefined,
        act: undefined,
        cnf: undefined,
      },
    ]);
    expect(minted.value).toEqual({ token: JSON.stringify(signed[0]), expiresIn: 300 });
  });

  test('mints nothing for a delegation, and says so', async () => {
    const delegation: PuniGrant = { ...selfGrant, kind: 'delegation', agent: 'agent-scribe' };
    const { minted, signed } = await mintSelfClaims(delegation);
    expect(minted).toEqual({ problem: 'the grant grant_self is a delegation, not a self grant' });
    expect(signed).toEqual([]);
  });

  test('mints nothing for a self grant that has ended, as mint judges it', async () => {
    const { minted, signed } = await mintSelfClaims({ ...selfGrant, expiresAt: now });
    expect(minted).toEqual({ problem: 'the grant grant_self has ended' });
    expect(signed).toEqual([]);
  });
});
