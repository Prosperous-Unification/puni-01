import { randomUUID } from 'node:crypto';
import { type } from 'arktype';
import { createTestDnsResolver } from '@puni-monorepo/user-platform-dns';
import { createSafeFetch } from '@puni-monorepo/user-platform-outbound';
import { PuniTestKeycloakRefused } from './failures';
import { type PuniKeycloakPerson, signInAtKeycloak } from './keycloak-browser';
import { serviceVariables } from './local-hosts';
import { startUnnamedService } from './pinned-services';

/** Keycloak names itself as it is asked, so its issuers are at this name, which a safe fetch maps. */
const testHost = 'keycloak.test';

const adminToken = type({ access_token: 'string' });

/** Keycloak's admin API at `server`, whose user and password are the administrator's. */
function createAdminClient(server: URL) {
  const refuse = async (asked: string, response: Response): Promise<never> => {
    const reason = `it answers ${String(response.status)} ${await response.text()}`;
    throw new PuniTestKeycloakRefused({ details: { asked, reason } });
  };
  /** Its tokens last a minute, so each request takes a new one. */
  const takeToken = async (): Promise<string> => {
    const response = await Bun.fetch(
      new URL('/realms/master/protocol/openid-connect/token', server.origin),
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          client_id: 'admin-cli',
          username: decodeURIComponent(server.username),
          password: decodeURIComponent(server.password),
        }),
      },
    );
    if (!response.ok) {
      const asked = `accept the administrator ${serviceVariables.keycloak} names`;
      return refuse(asked, response);
    }
    return adminToken.assert(await response.json()).access_token;
  };
  return async (method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object) => {
    const response = await Bun.fetch(new URL(`/admin/realms${path}`, server.origin), {
      method,
      headers: {
        authorization: `Bearer ${await takeToken()}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    if (!response.ok) return refuse(`take ${method} /admin/realms${path}`, response);
    return response.headers.get('location')?.split('/').at(-1) ?? '';
  };
}

/** The properties of a person that a SAML response carries as attributes. */
const samlAttributes = ['id', 'email', 'firstName', 'lastName'];

/**
 * The Keycloak `PUNI_TEST_KEYCLOAK_URL` names, or one started here. It starts with no realm but its
 * administrator's, so a test makes the realms it needs. `testHosts` is what the safe fetch of the
 * app under test is given to reach it.
 */
export async function openTestKeycloak() {
  await startUnnamedService('keycloak');
  const server = URL.parse(process.env[serviceVariables.keycloak] ?? '');
  if (server === null || server.username === '' || server.password === '') {
    const reason = `${serviceVariables.keycloak} must be its URL, with the administrator's user and password`;
    throw new PuniTestKeycloakRefused({ details: { asked: 'get a usable address', reason } });
  }
  const requestAdmin = createAdminClient(server);
  const testHosts: ReadonlyMap<string, string> = new Map([[testHost, server.hostname]]);
  const outbound = createSafeFetch({ dnsResolver: createTestDnsResolver({}), testHosts });
  const origin = new URL(server.origin);
  origin.hostname = testHost;

  return {
    testHosts,
    /** A new identity provider under a generated name, for OIDC and SAML, until `remove`. */
    createRealm: async () => {
      const realm = `realm-${randomUUID()}`;
      await requestAdmin('POST', '', { realm, enabled: true, sslRequired: 'none' });
      const issuer = new URL(`/realms/${realm}`, origin).href;
      return {
        /** Of its OIDC tokens, and its SAML entity id. */
        issuer,
        discoveryUrl: `${issuer}/.well-known/openid-configuration`,
        samlMetadataUrl: `${issuer}/protocol/saml/descriptor`,
        /** An app that signs people in by OIDC; a `*` ends a URI that stands for all below it. */
        async addOidcClient({ redirectUris }: { readonly redirectUris: readonly string[] }) {
          const clientId = `client-${randomUUID()}`;
          const clientSecret = randomUUID();
          await requestAdmin('POST', `/${realm}/clients`, {
            clientId,
            secret: clientSecret,
            protocol: 'openid-connect',
            publicClient: false,
            redirectUris,
          });
          return { clientId, clientSecret };
        },
        /** An app that signs people in by SAML, whose signed responses go to `acsUrl`. */
        async addSamlClient({
          entityId,
          acsUrl,
        }: {
          readonly entityId: string;
          readonly acsUrl: string;
        }): Promise<void> {
          await requestAdmin('POST', `/${realm}/clients`, {
            clientId: entityId,
            protocol: 'saml',
            redirectUris: [acsUrl],
            attributes: {
              saml_assertion_consumer_url_post: acsUrl,
              saml_name_id_format: 'email',
              'saml.assertion.signature': 'true',
              'saml.server.signature': 'true',
              'saml.client.signature': 'false',
              'saml.force.post.binding': 'true',
              'saml.authnstatement': 'true',
            },
            protocolMappers: samlAttributes.map((name) => ({
              name,
              protocol: 'saml',
              protocolMapper: 'saml-user-property-mapper',
              config: { 'user.attribute': name, 'attribute.name': name },
            })),
          });
        },
        /** A person with a generated user name and password. */
        async addPerson({
          email,
          emailVerified = true,
        }: {
          readonly email: string;
          readonly emailVerified?: boolean;
        }): Promise<PuniKeycloakPerson> {
          const username = `person-${randomUUID()}`;
          const password = randomUUID();
          const subject = await requestAdmin('POST', `/${realm}/users`, {
            username,
            email,
            emailVerified,
            enabled: true,
            firstName: 'Test',
            lastName: 'Person',
            credentials: [{ type: 'password', value: password, temporary: false }],
          });
          return { subject, username, email, password };
        },
        /** Gives the person, still the same subject, another address. */
        async replaceEmail(person: PuniKeycloakPerson, email: string): Promise<PuniKeycloakPerson> {
          await requestAdmin('PUT', `/${realm}/users/${person.subject}`, {
            email,
            emailVerified: true,
          });
          return { ...person, email };
        },
        signIn: (url: string | URL, person: PuniKeycloakPerson) =>
          signInAtKeycloak(outbound, new URL(url), person),
        async remove(): Promise<void> {
          await requestAdmin('DELETE', `/${realm}`);
        },
      };
    },
  };
}
