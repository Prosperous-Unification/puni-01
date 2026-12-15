import { describe, expect, test } from 'bun:test';
import type {
  PuniOidcConnection,
  PuniOidcRegistrar,
  PuniSamlConnection,
  PuniSamlRegistrar,
} from '@puni-monorepo/user-platform-ports';
import type { PuniOidcRegistration, PuniSamlRegistration, PuniSsoRegistrationPorts } from './index';

const issuer = 'https://idp.example.test/realms/first';
const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
const document = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  jwks_uri: `${issuer}/keys`,
  userinfo_endpoint: `${issuer}/userinfo`,
  token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
};
const asked: PuniOidcRegistration = {
  id: 'connection-1',
  organization: 'first',
  person: 'ada',
  discoveryUrl,
  clientId: 'client-1',
  clientSecret: 'hunter2',
  domain: 'people.example',
  signal: new AbortController().signal,
};

interface World {
  readonly role?: 'owner' | 'admin' | 'member' | undefined;
  /** The role once the transaction has begun, where it changed. */
  readonly laterRole?: 'member';
  /** How many connections the person has once the new one is written. */
  readonly count?: number;
  readonly domainHolder?: string;
  /** What the discovery URL answers. */
  readonly answer?: () => Response;
  /** Hosts the fetch refuses, as the safe fetch does a private one. */
  readonly privateHosts?: readonly string[];
  readonly testHosts?: ReadonlyMap<string, string>;
}

/** Ports over memory, with what was registered and the steps taken. */
function openMemory({
  role = 'admin',
  laterRole,
  count = 1,
  domainHolder = 'first',
  answer = () => Response.json(document),
  privateHosts = [],
  testHosts,
}: World = {}) {
  const steps: string[] = [];
  const logged: string[] = [];
  const registered: (PuniOidcConnection | PuniSamlConnection)[] = [];
  const registrar = {
    register: (connection: PuniOidcConnection | PuniSamlConnection) => {
      steps.push(`register ${connection.id}`);
      registered.push(connection);
      return Promise.resolve();
    },
  };
  const ports: PuniSsoRegistrationPorts & {
    readonly oidcRegistrar: PuniOidcRegistrar;
    readonly samlRegistrar: PuniSamlRegistrar;
  } = {
    testHosts,
    outboundFetch: {
      fetch: (url, { method = 'GET', redirect } = {}) => {
        steps.push(`${method} ${url.href} ${String(redirect)}`);
        return privateHosts.includes(url.hostname)
          ? Promise.reject(new Error(`a request to ${url.hostname} is refused: not public`))
          : Promise.resolve(method === 'GET' ? answer() : new Response(null, { status: 405 }));
      },
    },
    transactionRunner: {
      run: (work) => {
        steps.push('begin');
        return work(undefined);
      },
    },
    locks: {
      lock: (key) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    memberships: {
      byKey: (key) => {
        if (key.organization !== 'first' || key.person !== 'ada') return Promise.resolve(undefined);
        const now = steps.includes('begin') ? (laterRole ?? role) : role;
        return Promise.resolve({ ...key, role: now });
      },
    },
    domainClaims: {
      verifiedClaimOf: (domain) =>
        Promise.resolve({ organization: domainHolder, domain, challenge: 'c', state: 'verified' }),
    },
    logFailure: (what, cause) => {
      logged.push(`${what}: ${String(cause)}`);
    },
    ssoConnections: {
      countOfPerson: (person) => Promise.resolve(person === 'ada' ? count : 0),
      lock: (id) => {
        steps.push(`lock connection ${id}`);
        return Promise.resolve();
      },
      remove: (id) => {
        steps.push(`remove ${id}`);
        return Promise.resolve();
      },
      markDomainVerified: (id) => {
        steps.push(`verify ${id}`);
        return Promise.resolve();
      },
    },
    oidcRegistrar: registrar,
    samlRegistrar: registrar,
    // Reads only the fixture's certificate.
    certificateReader: {
      factsOf: (encoded) =>
        encoded === 'AAAA' ? { fingerprint: 'f', notAfter: new Date('2027-01-01') } : undefined,
    },
  };
  return {
    steps,
    logged,
    registered,
    register: async (changes: Partial<PuniOidcRegistration> = {}) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { registerOidcConnection } = await import('./index');
      return registerOidcConnection(ports, { ...asked, ...changes });
    },
    registerSaml: async (request: PuniSamlRegistration) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { registerSamlConnection } = await import('./index');
      return registerSamlConnection(ports, request);
    },
  };
}

describe('[p10] the registration of an OIDC provider', () => {
  test('registers what discovery found, asked before the transaction, and verifies its domain', async () => {
    const { register, registered, steps } = openMemory();
    expect(await register()).toEqual({ connection: { id: 'connection-1', domainVerified: true } });
    const { id, organization, clientId, clientSecret, domain } = asked;
    expect(registered).toEqual([
      {
        id,
        organization,
        clientId,
        clientSecret,
        domain,
        discoveryUrl,
        issuer,
        authorizationEndpoint: document.authorization_endpoint,
        tokenEndpoint: document.token_endpoint,
        jwksEndpoint: document.jwks_uri,
        userInfoEndpoint: document.userinfo_endpoint,
        tokenEndpointAuthentication: 'client_secret_basic',
      },
    ]);
    expect(steps).toEqual([
      `GET ${discoveryUrl} error`,
      `HEAD ${document.authorization_endpoint} manual`,
      `HEAD ${document.token_endpoint} manual`,
      `HEAD ${document.jwks_uri} manual`,
      `HEAD ${document.userinfo_endpoint} manual`,
      'register connection-1',
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'lock person:ada',
      'verify connection-1',
    ]);
  });

  test('leaves a domain the organization has not proven unverified', async () => {
    const { register, steps } = openMemory({ domainHolder: 'second' });
    expect(await register()).toEqual({ connection: { id: 'connection-1', domainVerified: false } });
    expect(steps).not.toContain('verify connection-1');
  });

  test.each([
    ['a member', { role: 'member' }, {}],
    ['a person of no organization', {}, { person: 'eve' }],
    ['an admin of another organization', {}, { organization: 'second' }],
  ] as const)('is refused to %s, and asks nothing', async (_name, world, changes) => {
    const { register, steps } = openMemory(world);
    expect(await register(changes)).toMatchObject({ refusal: { error: 'not-permitted' } });
    expect(steps).toEqual([]);
  });

  test('is refused to an admin who lost the role meanwhile, and its connection removed again', async () => {
    const { register, steps } = openMemory({ laterRole: 'member' });
    expect(await register()).toMatchObject({ refusal: { error: 'not-permitted' } });
    expect(steps.slice(steps.indexOf('begin'))).toEqual([
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'lock person:ada',
      'remove connection-1',
    ]);
  });

  test('is taken up to the tenth of a person, and one past it refused and removed again', async () => {
    expect(await openMemory({ count: 10 }).register()).toHaveProperty('connection');
    const { register, steps } = openMemory({ count: 11 });
    expect(await register()).toMatchObject({ refusal: { error: 'sso-connection-limit' } });
    expect(steps.at(-1)).toBe('remove connection-1');
    expect(steps).not.toContain('verify connection-1');
  });

  const unusable: readonly (readonly [string, World, string])[] = [
    [
      'whose discovery URL is at a private address',
      { privateHosts: ['idp.example.test'] },
      'the discovery document cannot be read',
    ],
    [
      'whose discovery URL answers an error',
      { answer: () => new Response('gone', { status: 404 }) },
      'the discovery URL answered 404',
    ],
    [
      'whose discovery URL answers no JSON',
      { answer: () => new Response('<html>') },
      'the discovery document cannot be read',
    ],
    [
      'whose document lacks an endpoint',
      { answer: () => Response.json({ ...document, jwks_uri: undefined }) },
      'the discovery document is refused: jwks_uri must be',
    ],
    [
      'whose document speaks for another issuer',
      { answer: () => Response.json({ ...document, issuer: 'https://other.example.test' }) },
      'the discovery URL is not the issuer followed by',
    ],
    [
      'that takes a client only by a signed assertion',
      {
        answer: () =>
          Response.json({
            ...document,
            token_endpoint_auth_methods_supported: ['private_key_jwt'],
          }),
      },
      'the token_endpoint takes neither client_secret_basic nor client_secret_post',
    ],
    ...(
      ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'userinfo_endpoint'] as const
    ).flatMap((name): (readonly [string, World, string])[] => [
      [
        `whose ${name} is at a private address`,
        {
          answer: () => Response.json({ ...document, [name]: 'https://inside.example.test/' }),
          privateHosts: ['inside.example.test'],
        },
        `the ${name} cannot be used`,
      ],
      [
        `whose ${name} is no https URL`,
        { answer: () => Response.json({ ...document, [name]: 'http://idp.example.test/' }) },
        `the ${name} must be an https URL`,
      ],
    ]),
  ];
  test.each(unusable)('is refused by name for one %s', async (_name, world, reason) => {
    const { register, registered } = openMemory(world);
    const answer = await register();
    expect(answer).toEqual({
      refusal: {
        error: 'sso-provider-refused',
        error_description: expect.stringContaining(reason) as string,
      },
    });
    expect(JSON.stringify(answer)).not.toContain('hunter2');
    expect(registered).toEqual([]);
  });

  test.each([
    ['idp.example.test', 'the discovery document at idp.example.test cannot be read'],
    ['inside.example.test', 'the token_endpoint at inside.example.test cannot be used'],
  ])('tells only the log why a request to %s failed', async (host, logged) => {
    const token_endpoint = 'https://inside.example.test/token';
    const answer = () => Response.json({ ...document, token_endpoint });
    const memory = openMemory({ answer, privateHosts: [host] });
    expect(JSON.stringify(await memory.register())).not.toContain('is refused: not public');
    expect(memory.logged).toEqual([
      `${logged}: Error: a request to ${host} is refused: not public`,
    ]);
  });

  test('asks a provider by plain http only at a test host', async () => {
    const plain = { discoveryUrl: discoveryUrl.replace('https:', 'http:') };
    const answer = () =>
      new Response(JSON.stringify(document).replaceAll('https:', 'http:'), { status: 200 });
    const { register, steps } = openMemory({ answer });
    expect(await register(plain)).toMatchObject({
      refusal: { error_description: 'the discovery URL must be an https URL' },
    });
    expect(steps).toEqual([]);
    const testHosts = new Map([['idp.example.test', '127.0.0.1']]);
    expect(await openMemory({ answer, testHosts }).register(plain)).toHaveProperty('connection');
  });
});

describe('[p10] the registration of a SAML provider', () => {
  const certificate = 'AAAA';
  const metadataUrl = 'https://idp.example.test/metadata';
  const signInUrl = 'https://idp.example.test/sso';
  const binding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
  const metadataOf = (location: string) =>
    `<EntityDescriptor entityID="idp"><IDPSSODescriptor><KeyDescriptor><X509Certificate>${certificate}</X509Certificate></KeyDescriptor><SingleSignOnService Binding="${binding}" Location="${location}"/></IDPSSODescriptor></EntityDescriptor>`;
  const metadataXml = metadataOf(signInUrl);
  const { id, organization, person, domain, signal } = asked;
  const common = { id, organization, person, domain, signal };
  const connection = {
    id,
    organization,
    domain,
    entityId: 'idp',
    signInUrl,
    signingCertificates: [certificate],
  };

  test('registers what its metadata says, given or fetched before the transaction', async () => {
    const answer = () => new Response(metadataXml);
    const written = [
      'register connection-1',
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'lock person:ada',
      'verify connection-1',
    ];
    for (const [metadata, asking] of [
      [{ metadataUrl }, [`GET ${metadataUrl} error`]],
      [{ metadataXml }, []],
    ] as const) {
      const { registerSaml, registered, steps } = openMemory({ answer });
      expect(await registerSaml({ ...common, ...metadata })).toEqual({
        connection: { id, domainVerified: true },
      });
      expect(registered).toEqual([connection]);
      expect(steps).toEqual([...asking, ...written]);
    }
  });

  test('is refused to a member, and asks nothing', async () => {
    const { registerSaml, steps } = openMemory({ role: 'member' });
    expect(await registerSaml({ ...common, metadataUrl })).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
    expect(steps).toEqual([]);
  });

  test.each([
    [{ metadataUrl: 'http://idp.example.test/' }, {}, 'the metadata URL must be an https URL'],
    [{ metadataUrl }, { privateHosts: ['idp.example.test'] }, 'the SAML metadata cannot be read'],
    [
      { metadataUrl },
      { answer: () => new Response('gone', { status: 404 }) },
      'the metadata URL answered 404',
    ],
    [{ metadataUrl }, { answer: () => new Response('<html>') }, 'the SAML metadata must have'],
    ...['http://idp.example.test/sso', 'javascript:alert(1)', 'data:text/html,1'].map(
      (location) =>
        [
          { metadataXml: metadataOf(location) },
          {},
          "the metadata's sign-in URL must be an https URL",
        ] as const,
    ),
  ] as const)('is refused by name for %j', async (metadata, world: World, reason) => {
    const { registerSaml, registered } = openMemory(world);
    expect(await registerSaml({ ...common, ...metadata })).toEqual({
      refusal: {
        error: 'sso-provider-refused',
        error_description: expect.stringContaining(reason) as string,
      },
    });
    expect(registered).toEqual([]);
  });

  test('refuses metadata whose signing certificate cannot be read, before it registers', async () => {
    const unreadable = metadataXml.replace(certificate, 'BBBB');
    const { registerSaml, steps } = openMemory();
    expect(await registerSaml({ ...common, metadataXml: unreadable })).toEqual({
      refusal: {
        error: 'sso-provider-refused',
        error_description: 'signing certificate 1 is no X.509 certificate',
      },
    });
    expect(steps).toEqual([]);
  });

  test('asks a provider by plain http only at a test host, and tells only the log why it failed', async () => {
    const plain = { ...common, metadataUrl: metadataUrl.replace('https:', 'http:') };
    const testHosts = new Map([['idp.example.test', '127.0.0.1']]);
    const answer = () => new Response(metadataOf(signInUrl.replace('https:', 'http:')));
    expect(await openMemory({ answer, testHosts }).registerSaml(plain)).toHaveProperty(
      'connection',
    );
    const failing = openMemory({ privateHosts: ['idp.example.test'] });
    expect(JSON.stringify(await failing.registerSaml({ ...common, metadataUrl }))).not.toContain(
      'not public',
    );
    expect(failing.logged).toEqual([
      'the SAML metadata at idp.example.test cannot be read: Error: a request to idp.example.test is refused: not public',
    ]);
  });
});
