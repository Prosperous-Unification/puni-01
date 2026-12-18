import { rejects } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import type { PuniRolloutState } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniIdpCertificate,
  PuniOidcConnection,
  PuniSamlConnection,
  PuniSsoConnectionChange,
  PuniSsoConnectionSettings,
} from '@puni-monorepo/user-platform-ports';
import type { PuniSsoManagementPorts } from './index';

const issuer = 'https://idp.example.test/realms/first';
const otherIssuer = 'https://other.example.test/realms/second';

const documentOf = (at: string) => ({
  issuer: at,
  authorization_endpoint: `${at}/authorize`,
  token_endpoint: `${at}/token`,
  jwks_uri: `${at}/keys`,
});

const stored: PuniSsoConnectionSettings = {
  id: 'connection-1',
  organization: 'first',
  domain: 'people.example',
  domainVerified: true,
  protocol: 'oidc',
  identity: {
    issuer,
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    clientId: 'client-1',
    authorizationEndpoint: `${issuer}/authorize`,
    tokenEndpoint: `${issuer}/token`,
    jwksEndpoint: `${issuer}/keys`,
  },
};

interface World {
  readonly connection?: PuniSsoConnectionSettings;
  readonly role?: 'owner' | 'admin' | 'member';
  /** The role the guard reads, where it changed since the request began. */
  readonly laterRole?: 'member';
  readonly state?: PuniRolloutState;
  readonly connections?: readonly string[];
  /** Fails the next write of the activity log, as a fault inside the guard would. */
  readonly isLogFailing?: boolean;
  /** Where another change moves the connection once this one has committed. */
  readonly movedOnTo?: string;
  /** Has enforced SSO refuse the asker's session the SSO settings. */
  readonly isSessionRefused?: boolean;
  /** The people with an identity of the connection; only ada is a member. */
  readonly linkedPeople?: readonly string[];
}

/** Ports over memory, a plugin that calls the guard as the SSO plugin does, and the steps taken. */
function openMemory({
  connection = stored,
  role = 'admin',
  laterRole,
  state = 'off',
  connections = ['connection-1', 'connection-2'],
  isLogFailing = false,
  movedOnTo,
  isSessionRefused = false,
  linkedPeople = [],
}: World = {}) {
  let current = connection;
  const steps: string[] = [];
  const activity: Omit<PuniActivity, 'at'>[] = [];
  const certificates: PuniIdpCertificate[] = [];
  const changes: PuniSsoConnectionChange[] = [];
  let isGuarding = false;
  const step = (name: string) => {
    steps.push(name);
    return Promise.resolve();
  };
  const runPlugin = async (id: string, guard: () => Promise<void>, write: () => void) => {
    steps.push('plugin begins', `plugin locks connection ${id}`);
    isGuarding = true;
    try {
      await guard();
    } catch {
      steps.push('plugin rolls back');
      throw new Error('SSO_PROVIDER_MUTATION_REJECTED');
    } finally {
      isGuarding = false;
    }
    write();
    steps.push('plugin commits');
  };
  const ports: PuniSsoManagementPorts & {
    readonly ssoConnectionChanger: {
      update(change: PuniSsoConnectionChange, guard: () => Promise<void>): Promise<void>;
      remove(id: string, guard: () => Promise<void>): Promise<void>;
    };
  } = {
    enforcedSettingsRefusal: () => {
      if (!isSessionRefused) return Promise.resolve(undefined);
      steps.push('judge the session');
      const error = 'sso-session-required';
      return Promise.resolve({ error, error_description: 'sign in through the provider' });
    },
    outboundFetch: {
      fetch: (url, { method = 'GET' } = {}) => {
        const at = url.href.replace('/.well-known/openid-configuration', '');
        return Promise.resolve(
          method === 'GET' ? Response.json(documentOf(at)) : new Response(null, { status: 405 }),
        );
      },
    },
    logFailure: () => undefined,
    certificateReader: {
      factsOf: (encoded) => ({
        fingerprint: `sha-of-${encoded}`,
        notAfter: new Date('2027-01-01'),
      }),
    },
    clock: { now: () => new Date('2026-12-15T10:00:00Z') },
    transactionRunner: {
      run: async (work) => {
        steps.push('begin');
        return work(undefined);
      },
    },
    locks: { lock: (key) => step(`lock ${key}`) },
    memberships: {
      byKey: (key) => {
        const now = isGuarding ? (laterRole ?? role) : role;
        if (isGuarding) steps.push('read role');
        return Promise.resolve(key.person === 'ada' ? { ...key, role: now } : undefined);
      },
    },
    organizations: {
      addActivity: (row) => {
        if (isLogFailing) return Promise.reject(new Error('the log refused the row'));
        const { organization, actor, session, action, target, summary } = row;
        activity.push({ organization, actor, session, action, target, summary });
        return step('log');
      },
    },
    rollouts: {
      stateOf: () => {
        steps.push('read rollout');
        return Promise.resolve(state);
      },
    },
    idpCertificates: {
      replaceOfConnection: (id, kept) => {
        certificates.splice(
          0,
          certificates.length,
          ...kept.map((one) => ({ ...one, connection: id })),
        );
        return step(`keep ${String(kept.length)} certificates`);
      },
      removeOfConnection: (id) => step(`remove certificates of ${id}`),
    },
    feedEvents: { queue: (event) => step(`queue ${event.kind} ${JSON.stringify(event.payload)}`) },
    linkedIdentities: {
      peopleOfConnection: () => Promise.resolve(linkedPeople),
      unlinkConnection: (id) => {
        steps.push(`unlink ${id}`);
        return Promise.resolve(2);
      },
    },
    domainClaims: {
      byKey: (key) => Promise.resolve({ ...key, challenge: 'c', state: 'verified' as const }),
      verifiedClaimOf: (domain) =>
        Promise.resolve({ organization: 'first', domain, challenge: 'c', state: 'verified' }),
      nameDiscoveryConnection: ({ domain, connection: id }) => step(`name ${id} at ${domain}`),
      forgetDiscoveryConnection: (id) => step(`forget naming of ${id}`),
    },
    ssoConnections: {
      settingsOf: (id) => Promise.resolve(id === current.id ? current : undefined),
      countOfPerson: () => Promise.resolve(1),
      idsOfOrganization: () => {
        steps.push('count connections');
        return Promise.resolve(connections);
      },
      lock: (id) => step(`lock connection ${id}`),
      remove: (id) => step(`remove ${id}`),
      markDomainVerified: (id) => step(`verify ${id}`),
    },
    ssoConnectionChanger: {
      update: (change, guard) =>
        runPlugin(change.id, guard, () => {
          changes.push(change);
          const domain = movedOnTo ?? change.domain ?? current.domain;
          current = { ...current, domain, domainVerified: false };
        }),
      remove: (id, guard) => runPlugin(id, guard, () => steps.push(`plugin deletes ${id}`)),
    },
  };
  const asked = {
    organization: 'first',
    connection: 'connection-1',
    person: 'ada',
    session: 'session-1',
  };
  const signal = new AbortController().signal;
  return {
    ports,
    steps,
    activity,
    certificates,
    changes,
    update: async (update: Record<string, string>) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { updateSsoConnection } = await import('./index');
      return updateSsoConnection(ports, { ...asked, signal, ...update });
    },
    remove: async () => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { deleteSsoConnection } = await import('./index');
      return deleteSsoConnection(ports, asked);
    },
    name: async (domain = 'people.example') => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { nameDiscoveryConnection } = await import('./index');
      return nameDiscoveryConnection(ports, { ...asked, domain });
    },
  };
}

const newDiscoveryUrl = `${otherIssuer}/.well-known/openid-configuration`;

describe('[p10] the change of a connection', () => {
  test('takes the connection row, then organization:<id>, before it reads the role and unlinks on an issuer change', async () => {
    const memory = openMemory();
    const answer = await memory.update({ discoveryUrl: newDiscoveryUrl });
    expect(answer).toEqual({
      connection: {
        id: 'connection-1',
        domain: 'people.example',
        domainVerified: true,
        protocol: 'oidc',
      },
    });
    expect(memory.steps).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'read role',
      'unlink connection-1',
      'log',
      'plugin commits',
    ]);
    expect(memory.changes).toMatchObject([
      {
        id: 'connection-1',
        protocol: 'oidc',
        provider: { issuer: otherIssuer, discoveryUrl: newDiscoveryUrl },
      },
    ]);
    expect(memory.activity).toEqual([
      {
        organization: 'first',
        action: 'sso-connection.update',
        actor: { kind: 'person', id: 'ada' },
        session: 'session-1',
        target: 'sso-connection:connection-1',
        summary: "changed provider, the provider's identity, which unlinked 2 identities",
      },
    ]);
  });

  test('unlinks nobody where the identity stays, and the log names no secret', async () => {
    const memory = openMemory();
    await memory.update({ clientSecret: 'hunter3' });
    expect(memory.steps).not.toContain('unlink connection-1');
    expect(JSON.stringify(memory.activity)).not.toContain('hunter3');
    await memory.update({ clientId: 'client-2' });
    expect(memory.steps).toContain('unlink connection-1');
  });

  test('unlinks where a provider without a UserInfo endpoint drops the stored one', async () => {
    const identity = { ...stored.identity, userInfoEndpoint: `${issuer}/userinfo` };
    const memory = openMemory({ connection: { ...stored, identity } as PuniSsoConnectionSettings });
    await memory.update({ discoveryUrl: `${issuer}/.well-known/openid-configuration` });
    expect(memory.steps).toContain('unlink connection-1');
  });

  test('takes both domains by name before it reads the rollout, and the moved one is marked where it is held', async () => {
    const memory = openMemory({ state: 'enforced' });
    const answer = await memory.update({ domain: 'a-people.example' });
    expect(answer).toMatchObject({
      connection: { domain: 'a-people.example', domainVerified: true },
    });
    expect(memory.steps).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'lock domain:a-people.example',
      'lock domain:people.example',
      'read role',
      'read rollout',
      'count connections',
      'forget naming of connection-1',
      'log',
      'plugin commits',
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:a-people.example',
      'verify connection-1',
    ]);
  });

  test('marks no connection that another change moved on before the mark took its locks', async () => {
    const memory = openMemory({ movedOnTo: 'later.example' });
    const answer = await memory.update({ domain: 'a-people.example' });
    expect(answer).toMatchObject({
      connection: { domain: 'a-people.example', domainVerified: false },
    });
    expect(memory.steps.slice(-4)).toEqual([
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:a-people.example',
    ]);
  });

  test("refuses by name to move an enforcing organization's last connection, and writes nothing", async () => {
    const memory = openMemory({ state: 'enforced', connections: ['connection-1'] });
    const answer = await memory.update({ domain: 'other.example' });
    expect(answer).toMatchObject({ refusal: { error: 'last-sso-connection' } });
    expect(memory.changes).toEqual([]);
    expect(memory.steps).toContain('plugin rolls back');
  });

  test('refuses a person who lost the role meanwhile, by the role read under the locks', async () => {
    const memory = openMemory({ laterRole: 'member' });
    const answer = await memory.update({ clientSecret: 'hunter3' });
    expect(answer).toMatchObject({ refusal: { error: 'not-permitted' } });
    expect(memory.changes).toEqual([]);
  });

  test('refuses the values of the other protocol, a connection of another organization and a member', async () => {
    expect(await openMemory().update({ metadataXml: '<x/>' })).toMatchObject({
      refusal: { error: 'sso-protocol-mismatch' },
    });
    const elsewhere = openMemory({ connection: { ...stored, organization: 'second' } });
    expect(await elsewhere.update({ clientSecret: 'x' })).toMatchObject({
      refusal: { error: 'sso-connection-not-found' },
    });
    const member = openMemory({ role: 'member' });
    expect(await member.update({ clientSecret: 'x' })).toMatchObject({
      refusal: { error: 'not-permitted' },
    });
    expect(member.steps).toEqual([]);
  });

  test("rejects with the guard's own failure, which the plugin would answer as a refusal", async () => {
    const memory = openMemory({ isLogFailing: true });
    await rejects(memory.update({ clientSecret: 'x' }), { message: 'the log refused the row' });
  });
});

describe('[p10] the SSO settings under enforcement', () => {
  test("refuse a session that enforcement admits not, by the read under the plugin's row and organization:<id>, and write nothing", async () => {
    const updating = openMemory({ isSessionRefused: true });
    expect(await updating.update({ clientSecret: 'hunter3' })).toMatchObject({
      refusal: { error: 'sso-session-required' },
    });
    expect(updating.steps).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'read role',
      'judge the session',
      'plugin rolls back',
    ]);
    const removing = openMemory({ isSessionRefused: true });
    expect(await removing.remove()).toMatchObject({ refusal: { error: 'sso-session-required' } });
    expect(removing.steps).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'read role',
      'judge the session',
      'plugin rolls back',
    ]);
    const naming = openMemory({ isSessionRefused: true });
    expect(await naming.name()).toMatchObject({ refusal: { error: 'sso-session-required' } });
    expect(naming.steps.slice(-2)).toEqual(['lock domain:people.example', 'judge the session']);
    for (const memory of [updating, removing, naming]) expect(memory.activity).toEqual([]);
  });
});

describe('[p10] a change that unlinks every identity of a connection', () => {
  const told = [
    'plugin begins',
    'plugin locks connection connection-1',
    'lock organization:first',
    'read role',
    'read role',
    'queue linked-state-changed {"person":"ada"}',
    'read role',
  ];

  test('tells the organization of each member who had one, under organization:<id>, at an identity change', async () => {
    const memory = openMemory({ linkedPeople: ['zed', 'ada'] });
    await memory.update({ discoveryUrl: newDiscoveryUrl });
    expect(memory.steps).toEqual([...told, 'unlink connection-1', 'log', 'plugin commits']);
  });

  test('tells it at a deletion, before the plugin deletes the identities', async () => {
    const memory = openMemory({ linkedPeople: ['zed', 'ada'] });
    await memory.remove();
    expect(memory.steps.slice(0, told.length + 3)).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'read role',
      'read rollout',
      'count connections',
      ...told.slice(4),
    ]);
    expect(memory.steps.at(-2)).toBe('plugin deletes connection-1');
  });

  test('tells nothing where the identity stays', async () => {
    const memory = openMemory({ linkedPeople: ['ada'] });
    await memory.update({ clientSecret: 'secret-2' });
    expect(memory.steps.filter((one) => one.startsWith('queue'))).toEqual([]);
  });
});

describe('[p10] the deletion of a connection', () => {
  test("takes organization:<id> and the connection's domain before it counts, and refuses the last one under enforcement", async () => {
    const memory = openMemory({ state: 'enforced', connections: ['connection-1'] });
    expect(await memory.remove()).toMatchObject({ refusal: { error: 'last-sso-connection' } });
    expect(memory.steps).toEqual([
      'plugin begins',
      'plugin locks connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'read role',
      'read rollout',
      'count connections',
      'plugin rolls back',
    ]);
  });

  test('removes its certificates and its naming for discovery, and logs it', async () => {
    const memory = openMemory({ state: 'enforced' });
    expect(await memory.remove()).toEqual({ deleted: 'connection-1' });
    expect(memory.steps.slice(-5)).toEqual([
      'remove certificates of connection-1',
      'forget naming of connection-1',
      'log',
      'plugin deletes connection-1',
      'plugin commits',
    ]);
    expect(memory.activity).toMatchObject([{ action: 'sso-connection.delete' }]);
  });
});

describe('[p10] naming a domain’s connection for home realm discovery', () => {
  test('takes the connection row, organization:<id> and domain:<name>, then writes and logs', async () => {
    const memory = openMemory();
    expect(await memory.name()).toEqual({
      named: { domain: 'people.example', connection: 'connection-1' },
    });
    expect(memory.steps).toEqual([
      'begin',
      'lock connection connection-1',
      'lock organization:first',
      'lock domain:people.example',
      'name connection-1 at people.example',
      'log',
    ]);
  });

  test('refuses a connection at another domain', async () => {
    expect(await openMemory().name('other.example')).toMatchObject({
      refusal: { error: 'sso-connection-elsewhere' },
    });
  });
});

describe('[p10] the registration of a SAML connection', () => {
  test('keeps its certificates and the log row in the registration’s transaction', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { registerSsoConnection } = await import('./index');
    const memory = openMemory();
    const certificate = 'AAAA';
    const metadataXml = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://idp.example.test/saml"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor><md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.test/saml/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
    const registered: (PuniOidcConnection | PuniSamlConnection)[] = [];
    const registrar = {
      register: (connection: PuniOidcConnection | PuniSamlConnection) => {
        registered.push(connection);
        return Promise.resolve();
      },
    };
    const answer = await registerSsoConnection(
      { ...memory.ports, oidcRegistrar: registrar, samlRegistrar: registrar },
      {
        id: 'connection-3',
        organization: 'first',
        person: 'ada',
        session: 'session-1',
        signal: new AbortController().signal,
        metadataXml,
        domain: 'people.example',
      },
    );
    expect(answer).toEqual({ connection: { id: 'connection-3', domainVerified: true } });
    expect(registered.map((connection) => Object.keys(connection).sort())).toEqual([
      ['domain', 'entityId', 'id', 'organization', 'signInUrl', 'signingCertificates'],
    ]);
    expect(memory.certificates).toEqual([
      { connection: 'connection-3', fingerprint: 'sha-of-AAAA', notAfter: new Date('2027-01-01') },
    ]);
    expect(memory.steps.slice(-2)).toEqual(['keep 1 certificates', 'log']);
    expect(memory.activity).toMatchObject([
      { action: 'sso-connection.register', summary: 'registered SAML at people.example' },
    ]);
  });
});
