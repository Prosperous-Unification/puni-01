import { expect, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTokenFlow } = await import('./token-endpoint.test-host');
  return openTokenFlow(dialect);
}

/** What a client branches on, and the text beside it. */
async function refusalOf(answer: Response) {
  const { error, error_description: description } = (await answer.json()) as Record<
    string,
    unknown
  >;
  return { status: answer.status, error, description };
}

/** The routes of oauth-provider, the device plugin and jwt() that auth's own endpoints replace. */
const replaced = [
  ['POST', '/oauth2/token'],
  ['POST', '/oauth2/introspect'],
  ['POST', '/oauth2/revoke'],
  ['GET', '/oauth2/userinfo'],
  ['POST', '/oauth2/userinfo'],
  ['POST', '/oauth2/update-consent'],
  ['POST', '/device/token'],
  ['POST', '/device/approve'],
  ['GET', '/token'],
] as const;

describeOnEachDialect("auth's own token endpoint", (dialect) => {
  test('[p10] issues for a code and for its refresh token tokens of the grant row that verify against the JWKS', async () => {
    const flow = await openFlow(dialect);
    const client = await flow.registerClient('none');
    const grant = await flow.addDelegation(client, {
      version: 4,
      scopes: ['mcp:read', 'mcp:write'],
    });
    const answer = await flow.askToken(flow.codeFields(client, await flow.writeCode(grant)));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const issued = (await answer.json()) as Record<string, unknown>;
    expect(issued).toMatchObject({
      token_type: 'Bearer',
      expires_in: 300,
      scope: 'mcp:read mcp:write',
    });
    const ofGrant = {
      iss: 'http://auth.example.test',
      aud: 'https://mcp.example.test/mcp',
      sub: grant.agent,
      sub_profile: 'ai_agent',
      act: { sub: flow.ada.id },
      org_id: 'org-a',
      client_id: client.client_id,
      puni_grant: grant.id,
      puni_fence: 4,
      scope: 'mcp:read mcp:write',
    };
    const first = await flow.verify(String(issued['access_token']));
    expect(first.payload).toMatchObject(ofGrant);
    expect(first.header).toMatchObject({ typ: 'at+jwt' });
    expect(first.payload.jti).toBeString();

    const refreshed = await flow.askToken({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: String(issued['refresh_token']),
    });
    expect(refreshed.status).toBe(200);
    const renewed = (await refreshed.json()) as Record<string, unknown>;
    expect(renewed['refresh_token']).not.toBe(issued['refresh_token']);
    expect((await flow.verify(String(renewed['access_token']))).payload).toMatchObject(ofGrant);

    // A refresh token rotates: the one just spent opens nothing more.
    const again = await flow.askToken({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: String(issued['refresh_token']),
    });
    expect(await refusalOf(again)).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: 'invalid refresh token',
    });
    // No row holds a refresh token as it was given.
    expect(await flow.readRaw('refresh_token', 'hash')).not.toContain(issued['refresh_token']);
  });

  test("[p10] refuses a code as oauth-provider's own token endpoint refuses it", async () => {
    const flow = await openFlow(dialect);
    const client = await flow.registerClient('none');
    const other = await flow.registerClient('none');
    const secretClient = await flow.registerClient('client_secret_post');
    const grant = await flow.addDelegation(client);
    const secretGrant = await flow.addDelegation(secretClient);
    // A spent code's replay revokes its grant, so it is of a grant of its own.
    const spentGrant = await flow.addDelegation(client);
    const ended = await flow.addSession();

    const spent = await flow.writeCode(spentGrant);
    expect((await flow.askToken(flow.codeFields(client, spent))).status).toBe(200);
    const cases = {
      'a spent code': flow.codeFields(client, spent),
      'an expired code': flow.codeFields(
        client,
        await flow.writeCode(grant, { expiresAt: new Date(Date.now() - 1000) }),
      ),
      'a code whose session has ended': flow.codeFields(
        client,
        await flow.writeCode(grant, { session: ended }),
      ),
      'another client': flow.codeFields(other, await flow.writeCode(grant)),
      'a wrong client secret': {
        ...flow.codeFields(secretClient, await flow.writeCode(secretGrant)),
        client_secret: 'not-the-secret',
      },
      'another redirect URI': {
        ...flow.codeFields(client, await flow.writeCode(grant)),
        redirect_uri: 'https://client.example.test/elsewhere',
      },
      'a wrong PKCE verifier': {
        ...flow.codeFields(client, await flow.writeCode(grant)),
        code_verifier: 'a'.repeat(43),
      },
    };
    await flow.endSession(ended);
    for (const [name, fields] of Object.entries(cases)) {
      const plugin = await refusalOf(await flow.askPluginToken(fields));
      const own = await refusalOf(await flow.askToken(fields));
      expect([name, own]).toEqual([name, plugin]);
      expect([name, own.status]).not.toEqual([name, 200]);
    }
    expect(await refusalOf(await flow.askToken(cases['a code whose session has ended']))).toEqual({
      status: 400,
      error: 'invalid_request',
      description: 'session no longer exists',
    });
    // A refusal of the request leaves the code, as oauth-provider leaves it, for a right retry.
    const retried = await flow.askToken(flow.codeFields(client, await flow.writeCode(grant)));
    expect(retried.status).toBe(200);
    const kept = {
      ...cases['another redirect URI'],
      redirect_uri: 'https://client.example.test/callback',
    };
    expect((await flow.askToken(kept)).status).toBe(200);
  });

  test('[p10] lets a client registered with a secret authenticate with it, in the body or by Basic', async () => {
    const flow = await openFlow(dialect);
    const posting = await flow.registerClient('client_secret_post');
    const postGrant = await flow.addDelegation(posting);
    const posted = await flow.askToken({
      ...flow.codeFields(posting, await flow.writeCode(postGrant)),
      client_secret: posting.client_secret ?? '',
    });
    expect(posted.status).toBe(200);
    const { access_token: token } = (await posted.json()) as Record<string, string>;
    expect((await flow.verify(token ?? '')).payload).toMatchObject({ sub: postGrant.agent });

    const basic = await flow.registerClient('client_secret_basic');
    const basicGrant = await flow.addDelegation(basic);
    const credentials = btoa(`${basic.client_id}:${basic.client_secret ?? ''}`);
    const fields = flow.codeFields(basic, await flow.writeCode(basicGrant));
    expect((await flow.askToken(fields, { authorization: `Basic ${credentials}` })).status).toBe(
      200,
    );
    const wrong = btoa(`${basic.client_id}:not-the-secret`);
    const refused = await flow.askToken(flow.codeFields(basic, await flow.writeCode(basicGrant)), {
      authorization: `Basic ${wrong}`,
    });
    expect(await refusalOf(refused)).toMatchObject({ status: 401, error: 'invalid_client' });
  });

  test('[p10] issues nothing for a code of another grant, of a grant not made by consent, or for another resource', async () => {
    const flow = await openFlow(dialect);
    const client = await flow.registerClient('none');
    const other = await flow.registerClient('none');
    const foreign = await flow.addDelegation(other);
    const selfGrant = await flow.addDelegation(client, { kind: 'self', authorizedBy: undefined });
    const revoked = await flow.addDelegation(client, { state: 'revoked' });
    const grant = await flow.addDelegation(client);
    const noGrant = 'the code names no grant made by consent for its client and person';
    const answers = [
      await flow.askToken(
        flow.codeFields(client, await flow.writeCode(foreign, { client: client.client_id })),
      ),
      await flow.askToken(flow.codeFields(client, await flow.writeCode(selfGrant))),
      await flow.askToken(
        flow.codeFields(client, await flow.writeCode(grant, { consentReference: 'consent_none' })),
      ),
    ];
    for (const answer of answers) {
      expect(await refusalOf(answer)).toEqual({
        status: 400,
        error: 'invalid_grant',
        description: noGrant,
      });
    }
    expect(
      await refusalOf(await flow.askToken(flow.codeFields(client, await flow.writeCode(revoked)))),
    ).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: `the grant ${revoked.id} is revoked`,
    });
    const elsewhere = {
      ...flow.codeFields(client, await flow.writeCode(grant)),
      resource: 'https://other.example.test/mcp',
    };
    expect(await refusalOf(await flow.askToken(elsewhere))).toMatchObject({
      status: 400,
      error: 'invalid_target',
    });
  });

  test('[p10] answers 404 on the routes it replaces, and unsupported_grant_type for client_credentials', async () => {
    const flow = await openFlow(dialect);
    for (const [method, path] of replaced) {
      const { status } = await flow.send(method, path, method === 'POST' ? {} : undefined);
      expect([method, path, status]).toEqual([method, path, 404]);
    }
    const client = await flow.registerClient('client_secret_post');
    const fields = {
      grant_type: 'client_credentials',
      client_id: client.client_id,
      client_secret: client.client_secret ?? '',
      scope: 'mcp:read',
    };
    expect(await refusalOf(await flow.askToken(fields))).toEqual({
      status: 400,
      error: 'unsupported_grant_type',
      description: 'unsupported grant_type client_credentials',
    });
  });

  test('[p10] refuses openid: at registration, at authorize and in a code', async () => {
    const flow = await openFlow(dialect);
    const registration = await flow.send('POST', '/oauth2/create-client', {
      redirect_uris: ['https://client.example.test/callback'],
      token_endpoint_auth_method: 'none',
      scope: 'openid mcp:read',
    });
    expect(registration.status).toBe(400);
    const client = await flow.registerClient('none');
    const authorize = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://client.example.test/callback',
      scope: 'openid mcp:read',
      state: 'state-1',
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
    });
    const refused = await flow.ask('GET', `/api/auth/oauth2/authorize?${authorize.toString()}`);
    const location = new URL(refused.headers.get('location') ?? 'http://none.example');
    expect(location.searchParams.get('error')).toBe('invalid_scope');
    expect(location.searchParams.has('code')).toBe(false);

    const grant = await flow.addDelegation(client);
    const code = await flow.writeCode(grant, { scope: 'openid mcp:read' });
    expect(await refusalOf(await flow.askToken(flow.codeFields(client, code)))).toMatchObject({
      status: 400,
      error: 'invalid_scope',
    });

    // A refresh asks for no more than its grant; the refused one leaves the token for a right retry.
    const issued = await flow.askToken(flow.codeFields(client, await flow.writeCode(grant)));
    const { refresh_token: token } = (await issued.json()) as Record<string, string>;
    const refresh = { grant_type: 'refresh_token', client_id: client.client_id };
    const widened = await flow.askToken({
      ...refresh,
      refresh_token: token ?? '',
      scope: 'openid',
    });
    expect(await refusalOf(widened)).toEqual({
      status: 400,
      error: 'invalid_scope',
      description: 'the requested scope exceeds the grant',
    });
    const kept = await flow.askToken({ ...refresh, refresh_token: token ?? '', scope: 'mcp:read' });
    expect(kept.status).toBe(200);
  });

  test('[p10] publishes an RFC 8414 document of only the endpoints it serves, all under PUNI_AUTH_URL', async () => {
    const flow = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { disabledPaths } = await import('./better-auth');
    const asked = (host: string) =>
      flow.http.handle(new Request(`${host}/.well-known/oauth-authorization-server`));
    const document = (await (await asked('http://auth.example.test')).json()) as Record<
      string,
      unknown
    >;
    // A server in front of auth forwards with its own host; the document is the same.
    expect(await (await asked('http://forwarding.example.test')).json()).toEqual(document);
    expect(document).toMatchObject({
      issuer: 'http://auth.example.test',
      grant_types_supported: [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:device_code',
        'urn:ietf:params:oauth:grant-type:token-exchange',
      ],
      client_id_metadata_document_supported: true,
      dpop_signing_alg_values_supported: ['EdDSA', 'ES256', 'ES512', 'PS256', 'RS256'],
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    });
    expect(document['scopes_supported']).not.toContain('openid');
    const addresses = Object.entries(document).filter(
      ([name]) => name.endsWith('_endpoint') || name.endsWith('_uri'),
    );
    expect(addresses.map(([name]) => name).sort()).toEqual([
      'authorization_endpoint',
      'device_authorization_endpoint',
      'introspection_endpoint',
      'jwks_uri',
      'registration_endpoint',
      'revocation_endpoint',
      'token_endpoint',
    ]);
    for (const [name, address] of addresses) {
      expect([name, String(address).startsWith('http://auth.example.test/api/auth/')]).toEqual([
        name,
        true,
      ]);
      const path = new URL(String(address)).pathname.slice('/api/auth'.length);
      expect(disabledPaths as readonly string[]).not.toContain(path);
      const isPosted = [
        'token_endpoint',
        'introspection_endpoint',
        'registration_endpoint',
        'revocation_endpoint',
      ].includes(name);
      const method = isPosted || name.startsWith('device_') ? 'POST' : 'GET';
      const { status } = await flow.ask(
        method,
        String(address),
        method === 'POST' ? {} : undefined,
      );
      expect([name, status]).not.toEqual([name, 404]);
    }
  });

  test('[p10] redeems one code once, and rotates one refresh token once, of two requests at once', async () => {
    const flow = await openFlow(dialect);
    const client = await flow.registerClient('none');
    const grant = await flow.addDelegation(client);
    const fields = flow.codeFields(client, await flow.writeCode(grant));
    await flow.openConnections(2);
    const redeemed = await Promise.all([flow.askToken(fields), flow.askToken(fields)]);
    expect(redeemed.map(({ status }) => status).sort()).toEqual([200, 400]);
    // The second was a replay, which revoked the grant; the refresh is of another.
    const other = await flow.addDelegation(client);
    const issued = (await (
      await flow.askToken(flow.codeFields(client, await flow.writeCode(other)))
    ).json()) as Record<string, string>;
    const refresh = {
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: issued['refresh_token'] ?? '',
    };
    await flow.openConnections(2);
    const rotated = await Promise.all([flow.askToken(refresh), flow.askToken(refresh)]);
    expect(rotated.map(({ status }) => status).sort()).toEqual([200, 400]);
  });
});
