import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import type { PuniTarget } from '@puni-monorepo/user-platform-domain';
import type { PuniVerifier } from './index';

const notesTool = 'org:org_acme/mcp:notes/tool:search' as PuniTarget;

/** Auth's live delegation of Ada's to the notes agent, as its introspection endpoint writes it. */
const activeBody = {
  sub: 'agent_notes',
  sub_profile: 'ai_agent',
  grant: {
    id: 'grant_delegation',
    kind: 'delegation',
    state: 'active',
    person: 'person_ada',
    organization: 'org_acme',
    chain: [],
    version: 3,
    expiresAt: '2026-12-31T00:00:00.000Z',
  },
  family: { state: 'active' },
  effective: { permissions: ['mcp-tool.read'], targets: ['org:org_acme/mcp:notes'] },
} as const;

describe('[p10] the verifier, with auth over HTTP', () => {
  test('refuses every call once auth has stopped and the window has passed', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createVerifier, verifyRequest } = await import('./index');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const tokens = await import('./tokens.test-host');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openAuthStandIn } = await import('./auth-stand-in.test-host');
    const auth = await openAuthStandIn(activeBody);
    const time = tokens.createManualClock(new Date('2026-12-16T10:00:00.000Z'));
    const verifier: PuniVerifier = createVerifier({
      jwksSource: auth.jwksSource,
      introspectionClient: auth.introspectionClient,
      clock: time.clock,
      issuer: auth.issuer,
      resource: tokens.resource,
      bearerMcpResources: [tokens.resource],
    });
    const tokenOf = (jti: string) =>
      tokens.signAccessToken(
        auth.signing,
        tokens.delegationClaims(time.nowSeconds(), { iss: auth.issuer, jti }),
      );
    const outcomeOf = async (token: string) => {
      const headers = new Headers({ authorization: `Bearer ${token}` });
      const request = { method: 'POST', url: tokens.resource, headers };
      const verification = await verifyRequest(verifier, request, 'mcp-tool.read', notesTool);
      return 'refusal' in verification ? verification.refusal : 'verified';
    };
    const token = await tokenOf('first');
    expect(await outcomeOf(token)).toBe('verified');
    expect(auth.introspected).toEqual([token]);

    await auth.stop();
    time.advance(1999);
    expect(await outcomeOf(token)).toBe('verified');
    time.advance(1);
    const refusal = await outcomeOf(token);
    assert.ok(refusal !== 'verified');
    expect(refusal.reason).toBe('auth-unavailable');
    expect(refusal.cause).toBeInstanceOf(Error);
    expect(await outcomeOf(await tokenOf('second'))).toMatchObject({ reason: 'auth-unavailable' });
    expect(auth.introspected).toEqual([token]);
  });
});

// Hosted qualification range fixture.
