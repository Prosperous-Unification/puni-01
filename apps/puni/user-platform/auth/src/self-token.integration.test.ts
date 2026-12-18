import { expect, test } from 'bun:test';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import type { PuniSelectionBody } from '@puni-monorepo/user-platform-contracts';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

const gatewayUrl = 'https://gw.example.test';

async function openFlow(dialect: 'sqlite' | 'postgres', options: { readonly gatewayUrl?: string }) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openIntrospectionFlow } = await import('./introspection-flow.test-host');
  return openIntrospectionFlow(dialect, options);
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** A new member of the organization, signed in by password in a browser of their own. */
async function signInMember(flow: Flow) {
  const person = await flow.members.addMember('member');
  const browser = await flow.signInWithPassword(person);
  /** Asks the selection route of the organization, as auth's fe does. */
  const select = async () => {
    const answer = await browser.ask('POST', `/organizations/${flow.organization.id}/selection`);
    const body = (await answer.json()) as PuniSelectionBody & { readonly error?: string };
    return { status: answer.status, cacheControl: answer.headers.get('cache-control'), body };
  };
  return { person, select };
}

describeOnEachDialect("auth's self tokens", (dialect) => {
  test('[p10] the selection route answers a 5-minute token of the self grant for the gateway, and a new one at each selection while session and grant live', async () => {
    const flow = await openFlow(dialect, { gatewayUrl });
    const { person, select } = await signInMember(flow);
    const first = await select();
    expect(first).toMatchObject({ status: 200, cacheControl: 'no-store' });
    const { grant, selfToken } = first.body;
    expect(selfToken?.expiresIn).toBe(300);
    const token = selfToken?.token ?? '';
    expect(decodeProtectedHeader(token).typ).toBe('at+jwt');
    const claims = decodeJwt(token);
    expect(claims).toMatchObject({
      iss: 'http://auth.example.test',
      sub: person.id,
      sub_profile: 'user',
      aud: gatewayUrl,
      scope: '',
      org_id: flow.organization.id,
      puni_grant: grant,
    });
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(300);
    expect(Object.keys(claims)).not.toContain('act');
    expect(Object.keys(claims)).not.toContain('cnf');

    expect(await flow.introspect(token, { as: flow.gatewayServer })).toMatchObject({
      status: 200,
      body: {
        active: true,
        sub: person.id,
        sub_profile: 'user',
        grant: { id: grant, kind: 'self', person: person.id, organization: flow.organization.id },
      },
    });
    // Only the gateway's server introspects the gateway's tokens.
    expect((await flow.introspect(token)).status).toBe(403);

    const again = await select();
    expect(again.body.grant).toBe(grant);
    const renewed = again.body.selfToken?.token ?? '';
    expect(renewed).not.toBe(token);
    expect(decodeJwt(renewed)).toMatchObject({ puni_grant: grant });
  });

  test('[p10] a self token is refused at introspection once its session row is deleted, and the route mints no other', async () => {
    const flow = await openFlow(dialect, { gatewayUrl });
    const { person, select } = await signInMember(flow);
    const token = (await select()).body.selfToken?.token ?? '';
    expect((await flow.introspect(token, { as: flow.gatewayServer })).body).toMatchObject({
      active: true,
    });
    const { adapter } = await flow.auth.$context;
    await adapter.deleteMany({ model: 'session', where: [{ field: 'userId', value: person.id }] });
    expect(await flow.introspect(token, { as: flow.gatewayServer })).toMatchObject({
      status: 200,
      body: { active: false },
    });
    const after = await select();
    expect(after).toMatchObject({ status: 401, body: { error: 'session-required' } });
    expect(after.body.selfToken).toBeUndefined();
  });

  test('[p10] where auth names no gateway, a selection answers no self token', async () => {
    const flow = await openFlow(dialect, {});
    const { select } = await signInMember(flow);
    const answer = await select();
    expect(answer).toMatchObject({ status: 200, body: { organization: flow.organization.id } });
    expect(Object.keys(answer.body)).not.toContain('selfToken');
  });
});
