import { expect, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openConsentFlow } = await import('./consent-flow.test-host');
  return openConsentFlow(dialect);
}

describeOnEachDialect('consent in two tabs of one session', (dialect) => {
  test('[p10] two authorize flows chosen at once each get the delegation their own tab chose', async () => {
    const flow = await openFlow(dialect);
    const tabs = { Left: flow.openTab(), Right: flow.openTab() };
    const started = {
      Left: await flow.startAuthorize(tabs.Left),
      Right: await flow.startAuthorize(tabs.Right),
    };
    expect(started.Left.page.pathname).toBe('/consent');
    await flow.openConnections(2);

    const [left, right] = await Promise.all(
      (['Left', 'Right'] as const).map(async (name) =>
        flow.codeOf(
          await flow.choose(tabs[name], started[name].oauthQuery, { new_agent_name: name }),
        ),
      ),
    );
    for (const [name, code] of [
      ['Left', left],
      ['Right', right],
    ] as const) {
      const answer = await flow.redeem(code ?? '', started[name].verifier);
      expect([name, answer.status]).toEqual([name, 200]);
      const { access_token: token } = (await answer.json()) as { readonly access_token: string };
      const claims = await flow.claimsOf(token);
      expect(claims).toMatchObject({ sub_profile: 'ai_agent', act: { sub: flow.ada.id } });
      const agent = await flow.store.agents.byId(String(claims.sub));
      expect([name, agent?.name]).toEqual([name, name]);
    }
    // Each choice was written for its own signed request, in the one session, and used once.
    const choices = await flow.readChoices();
    expect(choices.map(({ state }) => state)).toEqual(['used', 'used']);
    expect(new Set(choices.map(({ session }) => session)).size).toBe(1);
    expect(new Set(choices.map(({ requestDigest }) => requestDigest)).size).toBe(2);
  });

  test('[p10] an authorize after a completed one goes to the consent page again', async () => {
    const flow = await openFlow(dialect);
    const first = await flow.startAuthorize();
    const code = await flow.codeOf(
      await flow.choose(flow, first.oauthQuery, { new_agent_name: 'Scribe' }),
    );
    expect((await flow.redeem(code, first.verifier)).status).toBe(200);
    expect((await flow.startAuthorize()).page.pathname).toBe('/consent');
  });

  test("[p10] oauth-provider's consent route gives no code for a request without a choice", async () => {
    const flow = await openFlow(dialect);
    const { oauthQuery } = await flow.startAuthorize();
    const answer = await flow.send('POST', '/oauth2/consent', {
      accept: true,
      oauth_query: oauthQuery,
    });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ error: 'invalid_request' });
  });
});
