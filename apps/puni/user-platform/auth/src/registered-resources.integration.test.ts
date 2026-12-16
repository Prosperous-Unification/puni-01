import { rejects } from 'node:assert/strict';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'bun:test';
import {
  describeOnEachDialect,
  openTestStore,
  readRawRows,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import { createTestStorePath, makeTestSettings, noOutbound, openTestAuth } from './auth.test-host';
import { composeAuth } from './composition';
import { openConsentFlow } from './consent-flow.test-host';

const mcpResource = 'https://mcp.example.test/mcp';
const notesResource = 'https://notes.example.test/mcp';
const resources = { [mcpResource]: { claims: {} }, [notesResource]: { claims: { tier: 'gold' } } };

describeOnEachDialect("the resources auth's PUNI_AUTH_RESOURCES configures", (dialect) => {
  test('[p10] names the RFC 7591 registration endpoint in the RFC 8414 document, where a client registers itself', async () => {
    const flow = await openTestAuth({ dialect });
    const metadata = await flow.read('/.well-known/oauth-authorization-server');
    const { registration_endpoint: registration } = (await metadata.json()) as {
      readonly registration_endpoint?: string;
    };
    expect(registration).toBe('http://auth.example.test/api/auth/oauth2/register');
    const registered = await flow.ask('POST', registration ?? '', {
      client_name: 'Notes',
      redirect_uris: ['https://client.example.test/callback'],
      token_endpoint_auth_method: 'none',
    });
    expect(registered.status).toBe(201);
    expect(await registered.json()).toMatchObject({ client_id: expect.any(String) as string });
  });

  /** An empty migrated store, and a function that composes auth over it with `configured`. */
  const openStore = async () => {
    const store = await openTestStore(dialect);
    onTestFinished(() => store.close());
    const { storeConfig } = store;
    const composeOver = (configured: object) =>
      composeAuth(
        {
          ...makeTestSettings(''),
          PUNI_EMAIL_OUTBOX: join(createTestStorePath(), '..', 'outbox'),
          PUNI_AUTH_RESOURCES: JSON.stringify(configured),
          ...(storeConfig.dialect === 'postgres'
            ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
            : { PUNI_STORE_FILE: storeConfig.file }),
        },
        { transport: sendWithinMachine, ...noOutbound },
      );
    return { store, composeOver };
  };

  test('[p10] are each one resource row once auth has started, and a second start over the same store adds none', async () => {
    const { store, composeOver } = await openStore();
    const readIdentifiers = async () =>
      (await readRawRows(store, 'oauthResource', ['identifier']))
        .map(({ identifier }) => String(identifier))
        .sort();
    for (const start of ['first', 'second']) {
      const auth = await composeOver(resources);
      await auth.close();
      expect([start, await readIdentifiers()]).toEqual([start, [mcpResource, notesResource]]);
    }
  });

  test('[p10] stop start-up naming one that cannot be a resource row, as it is no absolute URI', async () => {
    const { composeOver } = await openStore();
    await rejects(composeOver({ ...resources, notes: { claims: {} } }), {
      message:
        /^PUNI_AUTH_RESOURCES names notes, of which oauth-provider made no resource row at start-up/u,
    });
  });

  test('[p10] link a client that registered itself, which then authorizes for one as far as consent', async () => {
    const flow = await openConsentFlow(dialect);
    const links = await readRawRows(flow.store, 'oauthClientResource', ['clientId', 'resourceId']);
    expect(links).toEqual([{ clientId: flow.client, resourceId: flow.resource }]);
    const { page } = await flow.startAuthorize();
    expect(page.pathname).toBe('/consent');
  });

  test('[p10] leave a resource auth is not configured with refused at authorize, as invalid_target', async () => {
    const flow = await openConsentFlow(dialect);
    const { answer } = await flow.askAuthorize(flow, 'https://other.example.test/mcp');
    const sentTo = await flow.nextAddressOf(answer);
    expect(sentTo.origin).toBe('https://client.example.test');
    expect(sentTo.searchParams.get('error')).toBe('invalid_target');
  });

  test('[p10] refuse authorize and refresh for one dropped from the setting, once auth starts again without it', async () => {
    const flow = await openConsentFlow(dialect);
    const { refreshToken } = await flow.delegate(flow, { new_agent_name: 'Notes' });
    // Auth again over the same store, configured with another resource only.
    const again = await composeAuth(
      {
        ...flow.settings,
        PUNI_AUTH_RESOURCES: JSON.stringify({ [notesResource]: { claims: {} } }),
      },
      { transport: sendWithinMachine, ...noOutbound },
    );
    onTestFinished(() => again.close());

    // Its row is there still, so a request of the earlier auth, whose session it has, is refused too.
    const { answer } = await flow.askAuthorize(flow);
    const sentTo = await flow.nextAddressOf(answer);
    expect(sentTo.searchParams.get('error')).toBe('invalid_target');

    const refreshed = await again.http.handle(
      new Request('http://auth.example.test/api/auth/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: flow.client,
          refresh_token: refreshToken ?? '',
        }),
      }),
    );
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ error: 'invalid_target' });

    // Configured again, it is authorized again, as far as consent.
    const restored = await composeAuth(flow.settings, {
      transport: sendWithinMachine,
      ...noOutbound,
    });
    onTestFinished(() => restored.close());
    const { page } = await flow.startAuthorize();
    expect(page.pathname).toBe('/consent');
  });
});
