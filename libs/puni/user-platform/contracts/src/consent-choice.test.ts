import { describe, expect, test } from 'bun:test';

describe('[p20] what the consent page answers for a signed request', () => {
  test('is read from JSON, with the signed query as the page got it', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readConsentChoiceRequest } = await import('./index');
    expect(
      readConsentChoiceRequest({ oauth_query: 'client_id=c&sig=s', agent: 'agent-1' }),
    ).toEqual<unknown>({
      value: {
        oauthQuery: 'client_id=c&sig=s',
        asThemself: false,
        agent: 'agent-1',
        newAgentName: undefined,
        targets: [],
        lifetimeSeconds: 86_400,
      },
    });
  });

  test("takes 'as themself' as the third choice, with no agent named", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readConsentChoiceRequest } = await import('./index');
    expect(
      readConsentChoiceRequest({ oauth_query: 'q', as_themself: true, lifetime_seconds: 60 }),
    ).toEqual<unknown>({
      value: {
        oauthQuery: 'q',
        asThemself: true,
        agent: undefined,
        newAgentName: undefined,
        targets: [],
        lifetimeSeconds: 60,
      },
    });
  });

  test.each([
    [{ oauth_query: 'q', as_themself: true, agent: 'agent-1' }, /as_themself/u],
    [{ oauth_query: 'q', as_themself: true, new_agent_name: 'Scribe' }, /as_themself/u],
    [{ oauth_query: 'q', as_themself: 'yes' }, /as_themself/u],
    [{ agent: 'agent-1' }, /oauth_query/u],
    [{ oauth_query: 'q' }, /agent/u],
    [{ oauth_query: 'q', agent: 'agent-1', targets: 'mcp:demo' }, /targets/u],
  ])('is refused naming what is wrong: %p', async (given, named) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readConsentChoiceRequest } = await import('./index');
    expect(readConsentChoiceRequest(given).problem).toMatch(named);
  });
});
