import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

type Keycloak = Awaited<ReturnType<Awaited<ReturnType<typeof loadLibrary>>['openTestKeycloak']>>;
type Realm = Awaited<ReturnType<Keycloak['createRealm']>>;

/** Runs `work` with a realm of its own, which the safe fetch reaches by its test host alone. */
async function withRealm(work: (realm: Realm) => Promise<void>): Promise<void> {
  const { createTestDnsResolver, openTestKeycloak, runWithoutPublicCalls } = await loadLibrary();
  await runWithoutPublicCalls(async () => {
    const { createRealm, testHosts } = await openTestKeycloak();
    const uninstall = installSafeFetch({ dnsResolver: createTestDnsResolver({}), testHosts });
    const realm = await createRealm();
    try {
      await work(realm);
    } finally {
      await realm.remove();
      uninstall();
    }
  });
}

const redirectUri = 'http://auth.example.test/callback';

interface Discovery {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly userinfo_endpoint: string;
}

/** An app that signs people in by OIDC at `realm`, up to what the provider says of them. */
async function openOidcApp(realm: Realm) {
  const { clientId, clientSecret } = await realm.addOidcClient({ redirectUris: [redirectUri] });
  const discovery = (await (await fetch(realm.discoveryUrl)).json()) as Discovery;
  return {
    discovery,
    signIn: async (person: Awaited<ReturnType<Realm['addPerson']>>) => {
      const url = new URL(discovery.authorization_endpoint);
      const state = randomUUID();
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        scope: 'openid email',
        redirect_uri: redirectUri,
        state,
      }).toString();
      const back = await realm.signIn(url, person);
      const { origin, pathname, searchParams } = new URL(back.url);
      expect(`${origin}${pathname}`).toBe(redirectUri);
      expect(searchParams.get('state')).toBe(state);
      const exchange = await fetch(discovery.token_endpoint, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: searchParams.get('code') ?? '',
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
        }),
      });
      const { access_token: accessToken } = (await exchange.json()) as { access_token: string };
      const userInfo = await fetch(discovery.userinfo_endpoint, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      return userInfo.json();
    },
  };
}

describe('[p10] a Keycloak without any realm', () => {
  test(
    'answers an OIDC sign-in by the realm the harness made, and not one with a wrong password',
    () =>
      withRealm(async (realm) => {
        const { discovery, signIn } = await openOidcApp(realm);
        expect(discovery.issuer).toBe(realm.issuer);
        const person = await realm.addPerson({ email: 'ada@people.example' });
        const stranger = await realm.addPerson({
          email: 'bob@people.example',
          emailVerified: false,
        });
        expect(await signIn(person)).toMatchObject({
          sub: person.subject,
          email: 'ada@people.example',
          email_verified: true,
        });
        expect(await signIn(stranger)).toMatchObject({
          sub: stranger.subject,
          email_verified: false,
        });
        await assert.rejects(
          signIn({ ...person, password: stranger.password }),
          /Keycloak did not sign .* in: .* Invalid username or password/,
        );
        const moved = await realm.replaceEmail(person, 'ada@elsewhere.example');
        expect(await signIn(moved)).toMatchObject({
          sub: person.subject,
          email: 'ada@elsewhere.example',
        });
      }),
    startTimeoutMs,
  );

  test(
    'answers a SAML sign-in by the realm the harness made, signed and to the request it was sent',
    () =>
      withRealm(async (realm) => {
        const entityId = 'http://auth.example.test/saml';
        const acsUrl = `${entityId}/acs`;
        await realm.addSamlClient({ entityId, acsUrl });
        const person = await realm.addPerson({ email: 'ada@people.example' });
        const metadata = await (await fetch(realm.samlMetadataUrl)).text();
        expect(metadata).toContain(`entityID="${realm.issuer}"`);
        const [, location = ''] =
          /<md:SingleSignOnService Binding="[^"]*HTTP-Redirect" Location="([^"]+)"/u.exec(
            metadata,
          ) ?? [];

        const requestId = `_${randomUUID()}`;
        const url = new URL(location);
        const issued = `ID="${requestId}" Version="2.0" IssueInstant="${new Date().toISOString()}"`;
        const request = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ${issued} Destination="${location}" AssertionConsumerServiceURL="${acsUrl}"><saml:Issuer>${entityId}</saml:Issuer></samlp:AuthnRequest>`;
        url.searchParams.set('SAMLRequest', deflateRawSync(request).toString('base64'));
        url.searchParams.set('RelayState', 'relay-1');

        const back = await realm.signIn(url, person);
        expect([back.method, back.url]).toEqual(['POST', acsUrl]);
        const form = new URLSearchParams(await back.text());
        expect(form.get('RelayState')).toBe('relay-1');
        const response = Buffer.from(form.get('SAMLResponse') ?? '', 'base64').toString();
        expect(response).toContain('urn:oasis:names:tc:SAML:2.0:status:Success');
        expect(response).toContain(`InResponseTo="${requestId}"`);
        expect(response).toMatch(/<saml:NameID [^>]*>ada@people\.example</u);
        expect(response).toContain(`>${person.subject}</saml:AttributeValue>`);
        expect(response.match(/<dsig:SignatureValue>/gu)).toHaveLength(2);
        const [, certificate = ''] =
          /<ds:X509Certificate>([^<]+)</u.exec(metadata) ?? assert.fail('no certificate');
        expect(response).toContain(certificate);
      }),
    startTimeoutMs,
  );
});

test(
  '[p10] the fixtures of flow 1 read back on each dialect',
  async () => {
    const { addFlow1Fixtures, openTestStore, runOnEachDialect } = await loadLibrary();
    await runOnEachDialect(async (dialect) => {
      const store = await openTestStore(dialect);
      try {
        expect(store.storeConfig.dialect).toBe(dialect);
        const fixtures = await addFlow1Fixtures(store);
        for (const seeded of [fixtures.automatic, fixtures.inviteOnly]) {
          const { organization, domain, joinPolicy, owner, admin, member } = seeded;
          const key = { organization: organization.id, domain };
          expect(await store.organizations.byId(organization.id)).toEqual(organization);
          expect(await store.domainClaims.verifiedClaimOf(domain)).toMatchObject(key);
          expect(await store.joinPolicies.byKey(key)).toEqual(joinPolicy);
          const found = await store.memberships.ofOrganization(organization.id);
          expect(new Map(found.map(({ role, person }) => [role, person]))).toEqual(
            new Map([
              ['owner', owner.id],
              ['admin', admin.id],
              ['member', member.id],
            ]),
          );
        }
        const { outsider } = fixtures;
        expect(await store.people.byEmail(outsider.email)).toEqual(outsider);
        expect(await store.memberships.ofPerson(outsider.id)).toEqual([]);
      } finally {
        await store.close();
      }
    });
  },
  startTimeoutMs,
);
