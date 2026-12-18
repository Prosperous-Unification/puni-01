import { randomBytes, randomUUID } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';
import type { PuniPerson, PuniRolloutState } from '@puni-monorepo/user-platform-ports';
import {
  addFlow1Fixtures,
  createTestDnsResolver,
  sendWithinMachine,
  stubProviders,
} from '@puni-monorepo/user-platform-testing';
import { openTestAuth, type PuniTestBrowser } from './auth.test-host';
import { openIdentityProvider } from './identity-provider.test-host';
import { createGate, socialClients } from './linking-flow.test-host';

const origin = 'http://auth.example.test';
const start = { callbackUrl: '/linked', errorUrl: '/refused' };

/** Where auth sends the browser in the end: its way on, or the name of a refusal. */
async function readEnd(answer: Response): Promise<string> {
  const location = answer.headers.get('location');
  if (location === null)
    throw new Error(`no redirect: ${String(answer.status)} ${await answer.text()}`);
  const { pathname, searchParams } = new URL(location, origin);
  return searchParams.get('error') ?? pathname;
}

/** The status and the body of `answer`. */
export async function readAnswer(answer: Response) {
  const text = await answer.text();
  return { status: answer.status, body: text === '' ? undefined : (JSON.parse(text) as unknown) };
}

/**
 * Auth on an empty store of `dialect` with the rows of flow 1, each of its two organizations with a
 * connection to the test's own identity provider that its admin registered and named for discovery
 * at its domain unless `isNamingDiscovery` is false, and Google, GitHub and Microsoft stubbed, all
 * until the running test ends. The admins stay signed in; the rollouts are off until `setRollout`.
 */
export async function openHomeRealmFlow(dialect: 'sqlite' | 'postgres', isNamingDiscovery = true) {
  const provider = await openIdentityProvider();
  const outbound = {
    dnsResolver: createTestDnsResolver({}),
    testHosts: provider.testHosts,
    transport: sendWithinMachine,
  };
  const auth = await openTestAuth({ dialect, more: socialClients, outbound });
  const uninstall = installSafeFetch(outbound);
  const providers = stubProviders();
  onTestFinished(() => {
    providers.restore();
    uninstall();
  });
  const fixtures = await addFlow1Fixtures(auth.store);
  const { adapter } = await auth.auth.$context;

  const addConnection = async (admin: PuniTestBrowser, organization: string, domain: string) => {
    const client = { clientId: randomUUID(), clientSecret: randomUUID() };
    const request = { ...client, domain, discoveryUrl: provider.discoveryUrl };
    const registered = await admin.ask(
      'POST',
      `/organizations/${organization}/sso-connections`,
      request,
    );
    if (!registered.ok) throw new Error(`no registration: ${await registered.text()}`);
    const { id } = (await registered.json()) as { readonly id: string };
    if (!isNamingDiscovery) return id;
    const path = `/organizations/${organization}/domains/${domain}/discovery-connection`;
    const named = await admin.ask('PUT', path, { connection: id });
    if (!named.ok) throw new Error(`no discovery connection: ${await named.text()}`);
    return id;
  };
  const { automatic, inviteOnly } = fixtures;
  const automaticAdmin = await auth.signInWithPassword(automatic.admin);
  const inviteOnlyAdmin = await auth.signInWithPassword(inviteOnly.admin);
  const connections = {
    automatic: await addConnection(automaticAdmin, automatic.organization.id, automatic.domain),
    inviteOnly: await addConnection(inviteOnlyAdmin, inviteOnly.organization.id, inviteOnly.domain),
  };

  /** Comes back from the test's own provider at `page`, which says `claims` of who signed in. */
  const comeBack = (
    browser: PuniTestBrowser,
    page: string,
    claims: Readonly<Record<string, unknown>>,
  ) => browser.ask('GET', provider.signIn(page, claims)).then(readEnd);
  const readPage = async (answer: Response): Promise<string> => {
    if (!answer.ok)
      throw new Error(`no sign-in page: ${String(answer.status)} ${await answer.text()}`);
    return ((await answer.json()) as { readonly url: string }).url;
  };
  return {
    auth,
    provider,
    providers,
    fixtures,
    connections,
    automaticAdmin,
    /** One more connection at the automatic join policy's domain, named as the others are. */
    addAutomaticConnection: () =>
      addConnection(automaticAdmin, automatic.organization.id, automatic.domain),
    /** Writes the rollout row of `organization`, which the routes of a later leaf set. */
    setRollout: async (organization: string, state: PuniRolloutState) => {
      await adapter.deleteMany({
        model: 'rollout',
        where: [{ field: 'organization', value: organization }],
      });
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      await adapter.create({ model: 'rollout', data: { organization, state } });
    },
    lookUp: (email: string, browser = auth.openBrowser()) =>
      browser.ask('POST', '/home-realm', { email }),
    /** The link-only sign-in by the password `password` of `email`, in `browser`. */
    askByPassword: (browser: PuniTestBrowser, email: string, password: string) =>
      browser.ask('POST', '/link-only-sign-ins/password', { email, password, ...start }),
    /** Starts the link-only sign-in by the person's password, and returns the provider's page. */
    startByPassword: async (person: PuniPerson, browser = auth.openBrowser()) => {
      const password = await auth.readPassword(person);
      const answer = await browser.ask('POST', '/link-only-sign-ins/password', {
        email: person.email,
        password,
        ...start,
      });
      return { browser, page: await readPage(answer) };
    },
    /**
     * Has `email` prove the account by Google, where the account Google knows as `id` signs in, and
     * returns the answer of its callback in `browser`.
     */
    proveByGoogle: async (browser: PuniTestBrowser, email: string, id: number) => {
      const started = await browser.ask('POST', '/link-only-sign-ins/providers', {
        email,
        provider: 'google',
        ...start,
      });
      const account = { id, name: 'Ada', email, emailVerified: true };
      const back = providers.google.approve(await readPage(started), account);
      return browser.ask('GET', back.url);
    },
    comeBack,
    readEnd,
    readPage,
    /** Links the account `accountId` of `providerId` to `person`, as a link made earlier did. */
    addAccount: async (person: string, providerId: string, accountId: string) => {
      const times = { createdAt: new Date(), updatedAt: new Date() };
      await adapter.create({
        model: 'account',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { userId: person, providerId, accountId, ...times },
      });
    },
    /** The people linked to an identity of `connection`, by its subject. */
    readLinked: async (connection: string): Promise<Readonly<Record<string, string>>> => {
      const accounts = await adapter.findMany<{ accountId: string; userId: string }>({
        model: 'account',
        where: [{ field: 'providerId', value: connection }],
      });
      return Object.fromEntries(accounts.map(({ accountId, userId }) => [accountId, userId]));
    },
    readIntents: () => auth.readRaw('link_intent', 'id'),
    readSignedIn: async (browser: PuniTestBrowser): Promise<string | undefined> => {
      const session = (await (await browser.send('GET', '/get-session')).json()) as {
        readonly user: { readonly email: string };
      } | null;
      return session?.user.email;
    },
    isMember: async (organization: string, person: string) =>
      (await auth.store.memberships.byKey({ organization, person })) !== undefined,
    /** Removes `person` from `organization`, as an admin or SCIM would, as a fixture. */
    remove: (organization: string, person: string) =>
      auth.transactionRunner.run(() =>
        auth.membershipPorts.memberships.remove({ organization, person }),
      ),
    /** A person signed up and verified at `domain` before its organization enforced SSO. */
    addPerson: (domain: string) =>
      auth.signUpVerified({ name: 'Ada', email: `person-${randomUUID()}@${domain}` }),
    /** Holds the next check of a password until the gate is released. */
    holdPasswordCheck: async () => {
      const gate = createGate();
      const { password } = await auth.auth.$context;
      const verify = password.verify.bind(password);
      const spy = spyOn(password, 'verify').mockImplementation(async (asked) => {
        spy.mockRestore();
        await gate.pass();
        return verify(asked);
      });
      onTestFinished(() => {
        spy.mockRestore();
      });
      return gate;
    },
    newPassword: () => randomBytes(16).toString('hex'),
  };
}
