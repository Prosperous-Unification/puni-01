import { expect, setDefaultTimeout, test } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case with SSO may pull and start Keycloak. */
const startTimeoutMs = 600_000;
const email = 'ada@people.example';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';

const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');

/** Whether `stored` is a sealed envelope, which holds none of `plain`. */
function isEnvelopeOf(stored: unknown, plain: readonly string[] = []): boolean {
  if (typeof stored !== 'string' || plain.some((text) => stored.includes(text))) return false;
  const envelope = JSON.parse(stored) as Record<string, unknown>;
  return (
    Object.keys(envelope).sort().join() === 'ciphertext,keyRef,keyVersion,wrappedKey' &&
    typeof envelope['ciphertext'] === 'string' &&
    typeof envelope['wrappedKey'] === 'string'
  );
}

async function openAuth(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  return openTestAuth({ dialect });
}

type Auth = Awaited<ReturnType<typeof openAuth>>;

async function readRawRowsOf(store: Auth['store'], table: string, columns: readonly string[]) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readRawRows } = await import('@puni-monorepo/user-platform-testing');
  return readRawRows(store, table, columns);
}

/** An account with a password, signed in in `count` browsers. */
async function signInMany(auth: Auth, address: string, count: number) {
  const password = randomBytes(16).toString('hex');
  const made = await auth.openBrowser().send('POST', '/sign-up/email', {
    name: 'Ada',
    email: address,
    password,
  });
  if (!made.ok) throw new Error(`the sign-up was refused: ${await made.text()}`);
  const browsers = [];
  for (let index = 0; index < count; index += 1) {
    const browser = auth.openBrowser();
    const answer = await browser.send('POST', '/sign-in/email', { email: address, password });
    if (!answer.ok) throw new Error(`the sign-in was refused: ${await answer.text()}`);
    browsers.push(browser);
  }
  const person = await auth.store.people.byEmail(address);
  if (person === undefined) throw new Error('the sign-up made no person');
  return { browsers, person: person.id };
}

async function readSessionId(browser: ReturnType<Auth['openBrowser']>): Promise<string> {
  const found = (await (await browser.send('GET', '/get-session')).json()) as {
    readonly session: { readonly id: string };
  };
  return found.session.id;
}

describeOnEachDialect('the secrets auth stores', (dialect) => {
  test(
    '[p10] after SSO and social callbacks and a device request, the columns of secrets hold only envelopes or hashes',
    async () => {
      setDefaultTimeout(startTimeoutMs);
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { openSsoFlow } = await import('./sso-flow.test-host');
      const sso = await openSsoFlow(dialect, socialClients);
      const { auth, provider } = sso;
      const linking = await openLinkingFlow(auth, dialect);
      const { organization, domain, admin } = sso.fixtures.automatic;

      const adminBrowser = await auth.signInWithPassword(admin);
      const client = { clientId: randomUUID(), clientSecret: randomUUID() };
      const registered = await sso.askToRegister(adminBrowser, organization.id, {
        ...client,
        domain,
        discoveryUrl: provider.discoveryUrl,
      });
      expect(registered.status).toBe(201);
      const { id: connection } = (await registered.json()) as { readonly id: string };
      const claims = { sub: randomUUID(), email: `colleague@${domain}`, name: 'Grace' };
      expect((await sso.signInOwn(connection, claims)).outcome).toBe('/welcome');

      const { browser } = await linking.signUp(email);
      await linking.verify(email);
      expect((await linking.signIn('google', email)).outcome).toBe('/in');
      expect(await linking.readAccounts()).toContain('google');

      const made = await browser.send('POST', '/oauth2/create-client', {
        redirect_uris: ['https://client.example.test/callback'],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp:read',
      });
      const oauthClient = (await made.json()) as { client_id: string; client_secret: string };
      expect(oauthClient.client_secret).toBeString();
      // This row stands for a client that asked for the device grant too.
      const { adapter } = await auth.auth.$context;
      await adapter.updateMany({
        model: 'oauthClient',
        where: [{ field: 'clientId', value: oauthClient.client_id }],
        update: { grantTypes: ['authorization_code', 'refresh_token', deviceGrant] },
      });
      const device = await auth.openBrowser().send('POST', '/device/code', {
        client_id: oauthClient.client_id,
        client_secret: oauthClient.client_secret,
        scope: 'mcp:read',
        dpop_jkt: sha256('a device key'),
        new_agent_name: 'Scribe',
      });
      expect(device.status).toBe(200);
      const { device_code: deviceCode } = (await device.json()) as { device_code: string };
      expect((await auth.send('GET', '/jwks')).status).toBe(200);

      const { store } = auth;
      const accounts = await readRawRowsOf(store, 'account', [
        'providerId',
        'accessToken',
        'refreshToken',
        'idToken',
      ]);
      const linked = accounts.filter(({ providerId }) => providerId !== 'credential');
      expect(linked.map(({ providerId }) => providerId).sort()).toEqual(
        [connection, 'google'].sort(),
      );
      for (const { accessToken, refreshToken, idToken } of linked) {
        expect(isEnvelopeOf(accessToken)).toBe(true);
        expect(isEnvelopeOf(idToken)).toBe(true);
        expect(refreshToken === null || isEnvelopeOf(refreshToken)).toBe(true);
      }
      const connections = await readRawRowsOf(store, 'ssoProvider', ['oidcConfig', 'samlConfig']);
      expect(connections).toHaveLength(1);
      expect(isEnvelopeOf(connections[0]?.['oidcConfig'], [client.clientSecret])).toBe(true);
      expect(connections[0]?.['samlConfig']).toBeNull();
      const keys = await readRawRowsOf(store, 'jwks', ['privateKey']);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every(({ privateKey }) => isEnvelopeOf(privateKey))).toBe(true);
      expect(await readRawRowsOf(store, 'deviceCode', ['deviceCode'])).toEqual([
        { deviceCode: `sha256:${sha256(deviceCode)}` },
      ]);
      expect(await readRawRowsOf(store, 'device_extension', ['deviceCode'])).toEqual([
        { deviceCode: `sha256:${sha256(deviceCode)}` },
      ]);
      expect(await readRawRowsOf(store, 'oauthClient', ['clientSecret'])).toEqual([
        { clientSecret: sha256(oauthClient.client_secret) },
      ]);
    },
    startTimeoutMs,
  );

  test("[p10] under the wrapper, a refresh after updateAge moves the session's expiry", async () => {
    const auth = await openAuth(dialect);
    const { browsers } = await signInMany(auth, email, 1);
    const [browser = auth.openBrowser()] = browsers;
    const session = await readSessionId(browser);
    const { adapter, sessionConfig } = await auth.auth.$context;
    // Its last refresh was longer than updateAge ago.
    const lastRefresh = Date.now() - (sessionConfig.updateAge + 60) * 1000;
    const expiresAt = new Date(lastRefresh + sessionConfig.expiresIn * 1000);
    await adapter.update({
      model: 'session',
      where: [{ field: 'id', value: session }],
      update: { expiresAt },
    });
    const readExpiry = async () => {
      const rows = await readRawRowsOf(auth.store, 'session', ['id', 'expiresAt']);
      const row = rows.find(({ id }) => id === session);
      return new Date(row?.['expiresAt'] as string | number | Date).getTime();
    };
    const before = await readExpiry();

    expect(await readSessionId(browser)).toBe(session);
    const after = await readExpiry();
    expect(after).toBeGreaterThan(before);
    expect(after).toBeGreaterThanOrEqual(Date.now() + (sessionConfig.expiresIn - 60) * 1000);
  });

  test("[p10] under the wrapper, revoking the other sessions keeps only the current one, and signing out everywhere none of the person's", async () => {
    const auth = await openAuth(dialect);
    const { browsers, person } = await signInMany(auth, email, 3);
    const other = await signInMany(auth, 'grace@people.example', 1);
    const [current = auth.openBrowser()] = browsers;
    const readSessionsOf = async (of: string) =>
      (await readRawRowsOf(auth.store, 'session', ['id', 'userId']))
        .filter(({ userId }) => userId === of)
        .map(({ id }) => id);
    expect(await readSessionsOf(person)).toHaveLength(4);

    expect((await current.send('POST', '/revoke-other-sessions', {})).status).toBe(200);
    expect(await readSessionsOf(person)).toEqual([await readSessionId(current)]);
    expect(await readSessionsOf(other.person)).toHaveLength(2);

    expect((await current.send('POST', '/revoke-sessions', {})).status).toBe(200);
    expect(await readSessionsOf(person)).toEqual([]);
    expect(await readSessionsOf(other.person)).toHaveLength(2);
  });
});
