import { describe, expect, test } from 'bun:test';

const given = {
  discoveryUrl: 'https://idp.example.test/.well-known/openid-configuration',
  clientId: 'client-1',
  clientSecret: 'hunter2',
  domain: 'People.Example',
};

describe('[p20] the request to register an OIDC connection', () => {
  test('keeps its four values, the domain in lower case, and drops all else', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionRequest } = await import('./index');
    const more = { overrideUserInfo: true, organizationId: 'other', domainVerified: true };
    expect(readSsoConnectionRequest({ ...given, ...more })).toEqual({
      value: { ...given, domain: 'people.example' },
    });
  });

  test.each([
    ['discoveryUrl', 'no address'],
    ['clientId', ''],
    ['clientSecret', 7],
    ['domain', 'people example'],
    ['domain', 'example'],
  ])('is refused naming %s, without a value it was given', async (name, value) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionRequest } = await import('./index');
    const { problem = '' } = readSsoConnectionRequest({ ...given, [name]: value });
    expect(problem).toStartWith(`${name} must be`);
    expect(problem).not.toContain('hunter2');
  });
});

describe('[p10] the request to register a SAML connection', () => {
  const domain = 'People.Example';
  const metadataUrl = 'https://idp.example.test/metadata';
  const metadataXml = '<EntityDescriptor/>';

  test.each([{ metadataUrl }, { metadataXml }])(
    'keeps where its metadata is and drops all else: %j',
    async (metadata) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { readSsoConnectionRequest } = await import('./index');
      expect(readSsoConnectionRequest({ ...given, ...metadata, domain })).toEqual({
        value: { ...metadata, domain: 'people.example' },
      });
    },
  );

  test.each([
    [{ metadataUrl: 'no address', domain }, 'metadataUrl must be'],
    [{ metadataXml: '', domain }, 'metadataXml must be'],
    [{ metadataXml: 'x'.repeat(1_048_577), domain }, 'metadataXml must be'],
    [{ metadataUrl }, 'domain must be'],
    [{ metadataUrl, metadataXml, domain }, 'give metadataUrl or metadataXml, not both'],
  ])('is refused by name, case %#', async (request, reason) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionRequest } = await import('./index');
    expect(readSsoConnectionRequest(request).problem).toStartWith(reason);
  });

  test('that is no object is refused', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionRequest } = await import('./index');
    for (const request of [undefined, null, 7, 'metadataUrl']) {
      expect(readSsoConnectionRequest(request)).toHaveProperty('problem');
    }
  });
});

describe('[p10] a back-channel logout address', () => {
  test.each(['backchannel_logout_uri', 'backChannelLogoutUri', 'back-channel-logout-url'])(
    'is refused by name at registration and at an update: %s',
    async (name) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { readSsoConnectionRequest, readSsoConnectionUpdate } = await import('./index');
      const address = { [name]: 'https://idp.example.test/logout' };
      for (const read of [readSsoConnectionRequest, readSsoConnectionUpdate]) {
        expect(read({ ...given, ...address }).problem).toBe(
          `${name} is refused: auth takes no back-channel logout`,
        );
      }
    },
  );
});

describe('[p10] the request to change a connection', () => {
  test('keeps the values it names of one protocol and drops all else', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionUpdate } = await import('./index');
    const more = { overrideUserInfo: true, allowIdpInitiated: true, organizationId: 'other' };
    expect(readSsoConnectionUpdate({ clientSecret: 'hunter3', ...more })).toEqual({
      value: { clientSecret: 'hunter3' },
    });
    expect(readSsoConnectionUpdate({ domain: 'Other.Example' })).toEqual({
      value: { domain: 'other.example' },
    });
    const metadataXml = '<EntityDescriptor/>';
    expect(readSsoConnectionUpdate({ metadataXml, ...more })).toEqual({ value: { metadataXml } });
  });

  test.each([
    [{}, 'give at least one value to change'],
    [{ overrideUserInfo: true }, 'give at least one value to change'],
    [{ clientId: 'client-2', metadataXml: '<x/>' }, 'give the values of OIDC or of SAML, not both'],
    [{ metadataUrl: 'https://idp.example.test/m', metadataXml: '<x/>' }, 'give metadataUrl or'],
    [{ discoveryUrl: 'no address' }, 'discoveryUrl must be'],
    [{ domain: 'example' }, 'domain must be'],
  ])('is refused by name, case %#', async (request, reason) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readSsoConnectionUpdate } = await import('./index');
    expect(readSsoConnectionUpdate(request).problem).toStartWith(reason);
  });

  test("to name a domain's connection for home realm discovery takes its id", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDiscoveryConnectionRequest } = await import('./index');
    expect(readDiscoveryConnectionRequest({ connection: 'c-1', more: 1 })).toEqual({
      value: { connection: 'c-1' },
    });
    expect(readDiscoveryConnectionRequest({ connection: '' }).problem).toStartWith(
      'connection must be',
    );
  });
});
