import { randomUUID } from 'node:crypto';
import dns, { type LookupAllOptions } from 'node:dns';
import { mock, onTestFinished, spyOn } from 'bun:test';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import {
  addFlow1Fixtures,
  createTestDnsResolver,
  openTestKeycloak,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import { openTestAuth } from './auth.test-host';
import { followFormPage } from './form-page.test-host';
import { openIdentityProvider } from './identity-provider.test-host';
import { startWithIntent } from './sso-round-trip';

type Auth = Awaited<ReturnType<typeof openTestAuth>>;
type Browser = ReturnType<Auth['openBrowser']>;
type Realm = Awaited<ReturnType<Awaited<ReturnType<typeof openTestKeycloak>>['createRealm']>>;
type ProviderPerson = Awaited<ReturnType<Realm['addPerson']>>;

export interface PuniTestRoundTrip {
  readonly browser: Browser;
  /** The provider's sign-in page that auth sent the browser to. */
  readonly page: string;
}

const origin = 'http://auth.example.test';

/** Where auth sends the browser in the end: its way on, or the name of a refusal and its text. */
async function readEnd(answer: Response) {
  const location = answer.headers.get('location');
  if (location === null) throw new Error(`no redirect: ${await answer.text()}`);
  const { href, pathname, searchParams } = new URL(location, origin);
  return {
    address: href,
    outcome: searchParams.get('error') ?? pathname,
    reason: searchParams.get('error_description'),
  };
}

async function readPage(answer: Response): Promise<string> {
  const { url } = (await answer.json()) as { readonly url?: string };
  if (url === undefined) throw new Error(`no sign-in page: ${String(answer.status)}`);
  return url;
}

/** Has the lookup the SSO plugin makes of `host` find `address`, until the running test ends. */
export function moveHost(host: string, address: string): void {
  const { lookup } = dns.promises;
  const replaceLookup = (replacement: unknown) =>
    mock.module('node:dns/promises', () => ({
      ...dns.promises,
      default: dns.promises,
      lookup: replacement,
    }));
  void replaceLookup((name: string, options: LookupAllOptions) =>
    name === host ? Promise.resolve([{ address, family: 4 }]) : lookup(name, options),
  );
  onTestFinished(() => void replaceLookup(lookup));
}

/** What auth logs from now on, until the running test ends. */
export function readLog(): () => string {
  const log = spyOn(console, 'error').mockImplementation(() => undefined);
  onTestFinished(() => {
    log.mockRestore();
  });
  return () => log.mock.calls.flat().map(String).join('\n');
}

/**
 * Auth on an empty store of `dialect` with the rows of flow 1, a realm of Keycloak and a provider
 * of the test's own, which only the safe fetch reaches, all until the running test ends. `more` are
 * settings of auth.
 */
export async function openSsoFlow(
  dialect: 'sqlite' | 'postgres',
  more: Readonly<Record<string, string>> = {},
) {
  const { createRealm, testHosts: keycloakHosts } = await openTestKeycloak();
  const provider = await openIdentityProvider();
  const testHosts = new Map([...keycloakHosts, ...provider.testHosts]);
  const outbound = {
    dnsResolver: createTestDnsResolver({}),
    testHosts,
    transport: sendWithinMachine,
  };
  const auth = await openTestAuth({ dialect, more, outbound });
  const uninstall = installSafeFetch(outbound);
  const realm = await createRealm();
  onTestFinished(async () => {
    await realm.remove();
    uninstall();
  });
  const fixtures = await addFlow1Fixtures(auth.store);
  const { adapter } = await auth.auth.$context;

  const askToRegister = async (
    browser: Browser,
    organization: string,
    request: Readonly<Record<string, unknown>>,
  ) => browser.ask('POST', `/organizations/${organization}/sso-connections`, request);
  const readConnection = async <Told extends object = object>(answer: Response) => {
    if (!answer.ok) throw new Error(`no registration: ${await answer.text()}`);
    return (await answer.json()) as Told & { readonly id: string };
  };
  const readId = async (answer: Response): Promise<string> => (await readConnection(answer)).id;
  const comeBack = (browser: Browser, address: string) => browser.ask('GET', address).then(readEnd);

  /** Brings back what the provider's page sent the browser away with: a link, or a form of its own. */
  const arrive = async (browser: Browser, back: Request) => {
    if (back.method === 'GET') return comeBack(browser, back.url);
    const from = new URL(realm.issuer).origin;
    const fields = new URLSearchParams(await back.clone().text());
    const answer = await browser.post(back.url, fields, { from });
    return readEnd(await followFormPage(browser, answer));
  };
  const finish = async ({ browser, page }: PuniTestRoundTrip, person: ProviderPerson) => {
    const back = await realm.signIn(page, person);
    return async () => (await arrive(browser, back)).outcome;
  };
  const askToLink = (browser: Browser, connection: string, callbackUrl = '/linked') =>
    browser.ask('POST', `/sso-connections/${connection}/links`, {
      callbackUrl,
      errorUrl: '/refused',
    });
  /** Starts a sign-in by auth's own route, which takes the connection's id, and `more` of the body. */
  const startSignIn = async (
    connection: string,
    more: Readonly<Record<string, string>> = {},
  ): Promise<PuniTestRoundTrip> => {
    const browser = auth.openBrowser();
    const answer = await browser.ask('POST', `/sso-connections/${connection}/sign-ins`, {
      callbackUrl: '/welcome',
      errorUrl: '/refused',
      ...more,
    });
    return { browser, page: await readPage(answer) };
  };
  return {
    auth,
    realm,
    provider,
    fixtures,
    askToRegister,
    /** The id of a new connection of `organization` to the realm, which `admin` registered. */
    register: async (admin: Browser, organization: string, domain: string): Promise<string> => {
      const client = await realm.addOidcClient({ redirectUris: [`${origin}/*`] });
      const request = { ...client, domain, discoveryUrl: realm.discoveryUrl };
      return readId(await askToRegister(admin, organization, request));
    },
    /** As `register`, of a SAML connection, by the address of the realm's metadata. */
    registerSaml: async (admin: Browser, organization: string, domain: string): Promise<string> => {
      const request = { metadataUrl: realm.samlMetadataUrl, domain };
      const { id, entityId, acsUrl } = await readConnection<Record<'entityId' | 'acsUrl', string>>(
        await askToRegister(admin, organization, request),
      );
      await realm.addSamlClient({ entityId, acsUrl });
      return id;
    },
    /** As `register`, of a connection to the test's own provider. */
    registerOwn: async (admin: Browser, organization: string, domain: string): Promise<string> => {
      const client = { clientId: randomUUID(), clientSecret: randomUUID() };
      const request = { ...client, domain, discoveryUrl: provider.discoveryUrl };
      return readId(await askToRegister(admin, organization, request));
    },
    startSignIn,
    askToLink,
    /** Starts to link, in the browser of a person signed in, the identity next signed in with. */
    startLink: async (
      browser: Browser,
      connection: string,
      callbackUrl?: string,
    ): Promise<PuniTestRoundTrip> => ({
      browser,
      page: await readPage(await askToLink(browser, connection, callbackUrl)),
    }),
    /** Starts in `browser` a sign-in that carries `intent`, whoever made it and wherever. */
    startWithIntent: async (
      browser: Browser,
      { connection, intent }: { readonly connection: string; readonly intent: string },
    ): Promise<PuniTestRoundTrip> => {
      const body = { providerId: connection, callbackURL: '/linked', errorCallbackURL: '/refused' };
      const { started } = await startWithIntent(intent, () =>
        auth.auth.api.signInSSO({ body, returnHeaders: true }),
      );
      browser.keepCookies(started.headers);
      return { browser, page: started.response.url };
    },
    /** Signs `person` in at the realm, and returns what brings their browser back to auth. */
    finish,
    arrive,
    signIn: async (connection: string, person: ProviderPerson) => {
      const { browser, page } = await startSignIn(connection);
      const back = await realm.signIn(page, person);
      return { browser, ...(await arrive(browser, back)) };
    },
    /** Signs somebody in through the test's own provider, which says `claims` of them. */
    signInOwn: async (connection: string, claims: Readonly<Record<string, unknown>>) => {
      const { browser, page } = await startSignIn(connection);
      return { browser, ...(await comeBack(browser, provider.signIn(page, claims))) };
    },
    /**
     * Runs `requests` at once, each on a connection of its own, and holds each where it has all the
     * provider says until every one has.
     */
    async runAtOnce(requests: readonly (() => Promise<string>)[]): Promise<string[]> {
      const count = requests.length;
      await auth.store.openConnections({ count, read: () => auth.read('/ready') });
      const all = Promise.withResolvers<undefined>();
      let held = 0;
      const send = globalThis.fetch;
      globalThis.fetch = Object.assign(
        async (...given: Parameters<typeof fetch>) => {
          const response = await send(...given);
          const [input] = given;
          const address = input instanceof Request ? input.url : String(input);
          if (!address.endsWith('/userinfo')) return response;
          held += 1;
          if (held === count) all.resolve(undefined);
          await all.promise;
          return response;
        },
        { preconnect: send.preconnect },
      );
      try {
        return await Promise.all(requests.map((request) => request()));
      } finally {
        globalThis.fetch = send;
      }
    },
    /** The people linked to an identity of `connection`, by its subject. */
    readLinked: async (connection: string): Promise<Readonly<Record<string, string>>> => {
      const where = [{ field: 'providerId', value: connection }];
      const accounts = await adapter.findMany<{ accountId: string; userId: string }>({
        model: 'account',
        where,
      });
      return Object.fromEntries(accounts.map(({ accountId, userId }) => [accountId, userId]));
    },
    /** Everyone's address, in order. */
    readAddresses: async (): Promise<readonly unknown[]> =>
      (await auth.readRaw('user', 'email')).sort(),
    readPerson: (email: string): Promise<PuniPerson | undefined> =>
      auth.store.people.byEmail(email),
    /** Who is signed in in `browser`, by their address. */
    readSignedIn: async (browser: Browser): Promise<string | undefined> => {
      const session = (await (await browser.send('GET', '/get-session')).json()) as {
        readonly user: { readonly email: string };
      } | null;
      return session?.user.email;
    },
    unlinkIdentity: async (browser: Browser, connection: string): Promise<number> => {
      const listed = (await (await browser.send('GET', '/list-accounts')).json()) as readonly {
        readonly id: string;
        readonly providerId: string;
      }[];
      const method = listed.find(({ providerId }) => providerId === connection)?.id ?? 'none';
      return (await browser.ask('DELETE', `/linked-methods/${encodeURIComponent(method)}`)).status;
    },
    /** The ids of every session there is, in order. */
    readSessions: async (): Promise<readonly unknown[]> =>
      (await auth.readRaw('session', 'id')).sort(),
    /** The connection that each session is stamped with, or null. */
    readStamps: () => auth.readRaw('session', 'ssoConnection'),
    /** The ids of the open link intents. */
    readIntents: () => auth.readRaw('link_intent', 'id'),
    /** Has every link intent be one made without a session, as by an email. */
    detachIntents: () =>
      adapter.updateMany({ model: 'link_intent', where: [], update: { session: null } }),
    expireIntents: () =>
      adapter.updateMany({
        model: 'link_intent',
        where: [],
        update: { expiresAt: new Date(Date.now() - 1000) },
      }),
  };
}
