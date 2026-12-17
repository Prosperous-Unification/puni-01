import { randomUUID } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import type { PuniTestBrowser } from './auth.test-host';
import { openHomeRealmFlow, readAnswer } from './home-realm.test-host';
import { createMeeting, holdAt } from './membership-flow.test-host';

const start = { callbackUrl: '/linked', errorUrl: '/refused' };

/** A signing certificate that openssl makes, in base64 without its PEM lines. */
function makeCertificate(): string {
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365'];
  const names = ['-subj', '/CN=idp.example', '-keyout', '/dev/null'];
  const made = Bun.spawnSync(['openssl', ...request, ...names], { stderr: 'pipe' });
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`);
  return made.stdout.toString().replace(/-----[A-Z ]+-----|\s/gu, '');
}

/** The metadata of a SAML provider of the test's own, which no test signs in through. */
function samlMetadataOf(certificate: string): string {
  const binding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
  const key = `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`;
  return `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://saml.example.test/idp"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">${key}<md:SingleSignOnService Binding="${binding}" Location="https://saml.example.test/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
}

/**
 * The home realm flow of `dialect`, with what the rollout's proof asks of it: SSO sign-ins through
 * the automatic organization's connection, sessions aged or confined by their rows, its activity
 * log and the file outbox.
 */
export async function openRolloutFlow(dialect: 'sqlite' | 'postgres') {
  const flow = await openHomeRealmFlow(dialect);
  const { auth, automatic, connections } = { ...flow, ...flow.fixtures };
  const organization = automatic.organization.id;
  const { adapter } = await auth.auth.$context;
  const subjects = new Map<string, string>();

  const claimsOf = (email: string) => {
    const sub = subjects.get(email) ?? randomUUID();
    subjects.set(email, sub);
    return { sub, name: 'Ada', email, email_verified: true };
  };
  const sessionOf = async (browser: PuniTestBrowser): Promise<string> => {
    const found = (await (await browser.send('GET', '/get-session')).json()) as {
      readonly session: { readonly id: string };
    } | null;
    if (found === null) throw new Error('the browser has no session');
    return found.session.id;
  };
  const changeSession = async (browser: PuniTestBrowser, update: Record<string, unknown>) => {
    const where = [{ field: 'id', value: await sessionOf(browser) }];
    await adapter.updateMany({ model: 'session', where, update });
  };
  /** Starts a link at `path` in `browser`, and comes back from the provider as `email`. */
  const link = async (browser: PuniTestBrowser, path: string, email: string) => {
    const page = await flow.readPage(await browser.ask('POST', path, start));
    return flow.comeBack(browser, page, claimsOf(email));
  };
  /** Signs `email` in through the automatic organization's connection, in a new browser. */
  const signInBySso = async (email: string, browser = auth.openBrowser()) => {
    const path = `/sso-connections/${connections.automatic}/sign-ins`;
    const page = await flow.readPage(await browser.ask('POST', path, start));
    const end = await flow.comeBack(browser, page, claimsOf(email));
    if (end !== '/linked') throw new Error(`the SSO sign-in ended at ${end}`);
    return browser;
  };
  /** Links the admin's own identity, signs them in by it, and makes SSO available from there. */
  const openSso = async () => {
    const linked = await link(
      flow.automaticAdmin,
      `/sso-connections/${connections.automatic}/links`,
      automatic.admin.email,
    );
    if (linked !== '/linked') throw new Error(`the admin's link ended at ${linked}`);
    const bySso = await signInBySso(automatic.admin.email);
    const moved = await bySso.ask('PUT', `/organizations/${organization}/rollout`, {
      state: 'available',
    });
    if (!moved.ok) throw new Error(`SSO was not made available: ${await moved.text()}`);
    return bySso;
  };
  return {
    ...flow,
    automatic,
    organization,
    readAnswer,
    claimsOf,
    sessionOf,
    link,
    signInBySso,
    openSso,
    move: async (browser: PuniTestBrowser, state: string) =>
      readAnswer(await browser.ask('PUT', `/organizations/${organization}/rollout`, { state })),
    readRollout: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('GET', `/organizations/${organization}/rollout`)),
    readPrompts: async (browser: PuniTestBrowser) =>
      readAnswer(await browser.ask('GET', '/link-prompts')),
    reauthenticate: async (browser: PuniTestBrowser, password: string) =>
      readAnswer(await browser.ask('POST', '/reauthentication', { password })),
    /** Has the session of `browser` have re-authenticated an hour ago. */
    ageSession: (browser: PuniTestBrowser) =>
      changeSession(browser, { reauthenticatedAt: new Date(Date.now() - 3_600_000) }),
    /** Has the session of `browser` be one the invite-only organization's provider just made. */
    confineSession: (browser: PuniTestBrowser) =>
      changeSession(browser, {
        ssoConnection: connections.inviteOnly,
        reauthenticatedAt: new Date(),
      }),
    readReauthenticatedAt: async (browser: PuniTestBrowser) =>
      (await auth.sessions.byId(await sessionOf(browser)))?.reauthenticatedAt,
    /** Registers a SAML connection at the automatic organization's domain, by its admin. */
    addSamlConnection: async () => {
      const metadataXml = samlMetadataOf(makeCertificate());
      const answer = await flow.automaticAdmin.ask(
        'POST',
        `/organizations/${organization}/sso-connections`,
        { metadataXml, domain: automatic.domain },
      );
      if (!answer.ok) throw new Error(`no SAML connection: ${await answer.text()}`);
      return ((await answer.json()) as { readonly id: string }).id;
    },
    readActions: async () =>
      (await auth.store.organizations.activityOf(organization)).map(({ action }) => action),
    /** How many mails the outbox holds for each of `people`. */
    countMails: async (people: readonly PuniPerson[]) => {
      const sent = await readFileOutbox(auth.outbox);
      return people.map(({ email }) => sent.filter(({ to }) => to === email).length);
    },
    openConnections: (count: number) =>
      auth.store.openConnections({ count, read: () => auth.read('/ready') }),
    /** Has the next `count` reads of a rollout row meet before any goes on. */
    meetAtRolloutRead: (count: number) => {
      holdAt(createMeeting(count), auth.rolloutPorts.rolloutSettings, 'byOrganization');
    },
    /** Counts the checks of a password from now on. */
    countPasswordChecks: async () => {
      const { password } = await auth.auth.$context;
      const spy = spyOn(password, 'verify');
      onTestFinished(() => {
        spy.mockRestore();
      });
      return () => spy.mock.calls.length;
    },
  };
}
