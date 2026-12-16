import { randomUUID } from 'node:crypto';
import { onTestFinished } from 'bun:test';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';
import type { PuniActivity, PuniPerson } from '@puni-monorepo/user-platform-ports';
import { createTestDnsResolver, sendWithinMachine } from '@puni-monorepo/user-platform-testing';
import { openTestAuth, type PuniTestBrowser } from './auth.test-host';
import { openIdentityProvider } from './identity-provider.test-host';
import { readAnswer } from './home-realm.test-host';
import { createMeeting, holdAt, openMembershipFlow } from './membership-flow.test-host';

const dayMs = 86_400_000;

/**
 * Auth on an empty store of `dialect` with the rows of flow 1, a provider of the test's own that an
 * admin registers OIDC connections to, and a clock the test moves on, all until the running test
 * ends.
 */
export async function openActivityLogFlow(dialect: 'sqlite' | 'postgres') {
  let movedMs = 0;
  const clock = { now: () => new Date(Date.now() + movedMs) };
  const provider = await openIdentityProvider();
  const outbound = {
    dnsResolver: createTestDnsResolver({}),
    testHosts: provider.testHosts,
    transport: sendWithinMachine,
  };
  const auth = await openTestAuth({ dialect, outbound, clock });
  const uninstall = installSafeFetch(outbound);
  onTestFinished(() => {
    uninstall();
  });
  const flow = await openMembershipFlow(auth);
  const { automatic } = flow.fixtures;
  const organization = automatic.organization.id;
  const { adapter } = await auth.auth.$context;
  const connections = `/organizations/${organization}/sso-connections`;

  return {
    ...flow,
    auth,
    automatic,
    organization,
    /** Moves the clock auth's own rules read to `days` after the real time. */
    moveClock: (days: number) => {
      movedMs = days * dayMs;
    },
    readLog: async (browser: PuniTestBrowser, query: Readonly<Record<string, string>> = {}) =>
      readAnswer(
        await browser.ask(
          'GET',
          `/organizations/${organization}/activity-log?${new URLSearchParams(query).toString()}`,
        ),
      ),
    /** Writes a row that a later leaf's change writes, as a fixture. */
    addRow: (row: Omit<PuniActivity, 'organization' | 'target' | 'summary'>) =>
      auth.store.organizations.addActivity({
        ...row,
        organization,
        target: `organization:${organization}`,
        summary: 'a change of a later leaf',
      }),
    countRows: async () => (await auth.store.organizations.activityOf(organization)).length,
    /** Registers an OIDC connection to the test's own provider with `clientSecret`, by `admin`. */
    registerOidc: async (admin: PuniTestBrowser, clientSecret: string) => {
      const request = {
        clientId: randomUUID(),
        clientSecret,
        domain: automatic.domain,
        discoveryUrl: provider.discoveryUrl,
      };
      const answer = await admin.ask('POST', connections, request);
      if (!answer.ok) throw new Error(`no registration: ${await answer.text()}`);
      return ((await answer.json()) as { readonly id: string }).id;
    },
    changeSecret: (admin: PuniTestBrowser, connection: string, clientSecret: string) =>
      admin.ask('PATCH', `${connections}/${connection}`, { clientSecret }),
    readCertificates: async (browser: PuniTestBrowser, connection: string) =>
      readAnswer(await browser.ask('GET', `${connections}/${connection}/certificates`)),
    /** A signing certificate of `connection` that ends at `notAfter`, as a registration stores it. */
    addCertificate: async (connection: string, fingerprint: string, notAfter: Date) => {
      await adapter.create({
        model: 'idp_certificate',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { connection, fingerprint, notAfter },
      });
    },
    /** How many mails the outbox holds for each of `people`. */
    countMails: async (people: readonly PuniPerson[]) => {
      const sent = await readFileOutbox(auth.outbox);
      return people.map(({ email }) => sent.filter(({ to }) => to === email).length);
    },
    /** Has the next `count` looks of the job for a warning's row meet before any goes on. */
    meetAtWarningLookup: (count: number) => {
      holdAt(createMeeting(count), auth.certificateWarningPorts.organizations, 'hasActivity');
    },
  };
}
