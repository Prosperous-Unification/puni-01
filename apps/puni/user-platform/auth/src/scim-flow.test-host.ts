import { randomUUID } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import { createScimClient } from '@puni-monorepo/user-platform-testing';
import { openLinkingFlow, socialClients } from './linking-flow.test-host';
import { openSsoFlow } from './sso-flow.test-host';

type Sso = Awaited<ReturnType<typeof openSsoFlow>>;
type ProviderPerson = Awaited<ReturnType<Sso['realm']['addPerson']>>;

const scimUrl = 'http://auth.example.test/api/auth/scim/v2';

/** What Keycloak signs of a person besides the subject: their user name, or by SAML their id. */
const externalIdClaims = { oidc: 'preferred_username', saml: 'id' } as const;

/**
 * As `openSsoFlow`, with social sign-ins by `social` and a directory that provisions the people of
 * the organization that joins them by themselves.
 */
export async function openScimFlow(dialect: 'sqlite' | 'postgres') {
  const sso = await openSsoFlow(dialect, socialClients);
  const { auth, realm, fixtures } = sso;
  const { organization, domain, admin } = fixtures.automatic;
  const { adapter } = await auth.auth.$context;
  const adminBrowser = await auth.signInWithPassword(admin);
  const { connection: directory, token } = await auth.auth.api.createSCIMManagedConnection({
    body: {
      creationRequestId: randomUUID(),
      provisioningDomainId: organization.id,
      actorId: admin.id,
      scopes: ['scim.users.read', 'scim.users.write'],
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  const scim = createScimClient({
    baseUrl: scimUrl,
    token,
    send: (request) => auth.http.handle(request),
  });

  const register = (protocol: 'oidc' | 'saml') =>
    (protocol === 'oidc' ? sso.register : sso.registerSaml)(adminBrowser, organization.id, domain);
  /** Has `connection` sign in whom the directory provisioned, by the claim of `protocol`. */
  const pair = (connection: string, protocol: 'oidc' | 'saml') =>
    adapter.update({
      model: 'ssoProvider',
      where: [{ field: 'providerId', value: connection }],
      update: {
        externalIdClaim: externalIdClaims[protocol],
        scimConnection: directory.connectionId,
      },
    });
  return {
    ...sso,
    social: await openLinkingFlow(auth, dialect),
    adminBrowser,
    organization,
    domain,
    scim,
    register,
    pair,
    registerPaired: async (protocol: 'oidc' | 'saml'): Promise<string> => {
      const connection = await register(protocol);
      await pair(connection, protocol);
      return connection;
    },
    /** A person of the realm with a new address at the organization's domain. */
    addColleague: () => realm.addPerson({ email: `colleague-${randomUUID()}@${domain}` }),
    /** Has the directory create `person`, whom a connection of `protocol` will name as it does. */
    provision: (person: ProviderPerson, protocol: 'oidc' | 'saml' = 'oidc') =>
      scim.createUser({
        userName: person.email,
        externalId: protocol === 'oidc' ? person.username : person.subject,
        emails: [{ value: person.email, primary: true }],
      }),
    /** Has the next transaction a plugin begins wait in `pass` before it. */
    holdNextTransaction: (pass: () => Promise<void>) => {
      const begin = adapter.transaction.bind(adapter);
      const spy = spyOn(adapter, 'transaction').mockImplementation((async (
        work: Parameters<typeof begin>[0],
      ) => {
        spy.mockRestore();
        await pass();
        return begin(work);
      }) as never);
      onTestFinished(() => {
        spy.mockRestore();
      });
    },
    addMember: (person: string) =>
      auth.store.memberships.add({ organization: organization.id, person, role: 'member' }),
    /** The people the directory has provisioned, by its external id of each. */
    readProvisioned: async (): Promise<Readonly<Record<string, string>>> => {
      const users = await adapter.findMany<{ externalId: string; userId: string }>({
        model: 'scimUser',
      });
      return Object.fromEntries(users.map(({ externalId, userId }) => [externalId, userId]));
    },
  };
}
