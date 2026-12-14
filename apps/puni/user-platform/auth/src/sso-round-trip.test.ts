import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';

const ended = { error: 'sso-link-intent-ended', error_description: 'start it again' };

const rowOf = (name: string, record: object) => ({
  identifier: createHash('sha256').update(name).digest('base64url'),
  value: JSON.stringify(record),
});
const answer = (work: () => Promise<unknown>) => async () => {
  await work();
  return new Response();
};

/** The hooks, which let no intent through, with the returns they asked about. */
async function openHooks() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { answerBrowser, samlRoundTripHooks, startWithIntent } = await import('./sso-round-trip');
  const asked: object[] = [];
  const hooks = samlRoundTripHooks((returned) => {
    asked.push(returned);
    return Promise.resolve(ended);
  });
  const request = new Request('http://auth.example.test/');
  return { answerBrowser, startWithIntent, hooks, asked, request };
}

describe('[p10] the verifications that carry a link intent through SAML', () => {
  test("are only the plugin's own AuthnRequests: none that a browser had written under another name", async () => {
    const { answerBrowser, asked, hooks, request } = await openHooks();
    const puniLink = { intent: 'intent-1', relayState: 'state-1' };
    const record = { id: 'request-1', puniLink };
    const others = [
      rowOf('saml-authn-request:request-2', record),
      rowOf('request-1', record),
      { ...rowOf('', record), identifier: 'saml-authn-request:request-1' },
      { ...rowOf('saml-authn-request:request-1', record), value: 'request-1' },
      rowOf('saml-authn-request:request-1', { id: 'request-1' }),
    ];
    for (const row of others) {
      await answerBrowser(
        request,
        answer(() => hooks.delete.before(row)),
      );
    }
    expect(asked).toEqual([]);
    const own = rowOf('saml-authn-request:request-1', record);
    await rejects(
      answerBrowser(
        request,
        answer(() => hooks.delete.before(own)),
      ),
      { status: 'BAD_REQUEST', body: { code: ended.error, message: ended.error_description } },
    );
    expect(asked).toEqual([
      { intent: 'intent-1', authnRequest: 'request-1', isStartingBrowser: false },
    ]);
  });

  test('take the intent with the relay state of its own start, and nothing outside a start', async () => {
    const { hooks, startWithIntent } = await openHooks();
    const relayState = rowOf('state-1', { oauthState: 'state-1' });
    const sent = rowOf('saml-authn-request:request-1', { id: 'request-1' });
    expect(await hooks.create.before(sent)).toBeUndefined();
    const { started, authnRequest } = await startWithIntent('intent-1', async () => [
      await hooks.create.before(relayState),
      await hooks.create.before(sent),
    ]);
    expect(authnRequest).toBe('request-1');
    const puniLink = { intent: 'intent-1', relayState: 'state-1' };
    expect(started).toEqual([
      undefined,
      // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
      { data: { value: JSON.stringify({ id: 'request-1', puniLink }) } },
    ]);
  });
});

test('[p10] a session at a callback that the resolver let nobody through is not made unstamped', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { ssoDatabaseHooksOf } = await import('./sso-sign-in');
  const never = () => Promise.reject(new Error('a new session asks nothing'));
  const { session } = ssoDatabaseHooksOf({
    resolveSsoUser: never,
    readSession: never,
    linkReturnRefusal: never,
    accountChangeRefusal: never,
  });
  for (const path of [
    '/sso/callback',
    '/sso/callback/:providerId',
    '/sso/saml2/sp/acs/:providerId',
  ]) {
    throws(() => session.create.before({}, { path }), {
      message: new RegExp(`at ${path} without`),
    });
  }
  expect(await session.create.before({}, { path: '/sign-in/email' })).toBeUndefined();
  expect(await session.create.before({}, null)).toBeUndefined();
});
