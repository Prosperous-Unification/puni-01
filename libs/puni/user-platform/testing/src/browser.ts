import { randomBytes, randomUUID } from 'node:crypto';
import dns from 'node:dns';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import { PuniToolUnstarted } from '@puni-monorepo/shared-service';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { PuniPublicCallsMade } from './failures';
import { isLocalHost } from './local-hosts';
import { openTestStore } from './stores';

const root = new URL('../../../../../', import.meta.url).pathname;
const entryFiles = {
  auth: join(root, 'apps/puni/user-platform/auth/src/main.ts'),
  authComposition: join(root, 'apps/puni/user-platform/auth/src/composition.ts'),
  fe: join(root, 'apps/puni/user-platform/fe/src/server/main.ts'),
  feBuild: join(root, 'apps/puni/user-platform/fe/src/build/main.ts'),
} as const;
const chromiumRemedy = 'install it with bun scripts/ci.ts chromium, as CI does';

async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (cause) {
    const missing = /Executable doesn't exist at (\S+)/u.exec(describeCause(cause))?.[1];
    if (missing === undefined) throw cause;
    const reason = `Playwright finds none at ${missing}: ${chromiumRemedy}`;
    throw new PuniToolUnstarted({ details: { tool: 'Chromium', reason }, cause });
  }
}

async function addVirtualAuthenticator(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('WebAuthn.enable', { enableUI: false });
  await session.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** Headless Chromium, whose pages may not reach off this machine: `close` then fails naming it. */
export async function openTestBrowser() {
  const browser = await launchChromium();
  const refused: string[] = [];
  return {
    /** A page in a context of its own, which shares no cookie with another. */
    openPage: async (): Promise<Page> => {
      const context = await browser.newContext();
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (isLocalHost(url.hostname)) return route.continue();
        refused.push(`the request to ${url.host}`);
        return route.abort('blockedbyclient');
      });
      return context.newPage();
    },
    /** Gives `page` an authenticator of its own that keeps discoverable passkeys and verifies the person. */
    addVirtualAuthenticator,
    close: async (): Promise<void> => {
      await browser.close();
      if (refused.length > 0) throw new PuniPublicCallsMade({ details: { calls: refused } });
    },
  };
}

type PuniTestStore = Awaited<ReturnType<typeof openTestStore>>;

const sessionAgeMs = 3_600_000;

/** Has every session of the person at `email` have re-authenticated an hour ago. */
export async function ageSessions(
  store: Pick<PuniTestStore, 'people' | 'betterAuthDatabase'>,
  { email }: { readonly email: string },
): Promise<void> {
  const person = await store.people.byEmail(email);
  if (person === undefined) throw new Error(`no person has the address ${email}`);
  const adapter = store.betterAuthDatabase(
    authSchemaOptions({ scimCredentialHashSecret: randomUUID() }),
  );
  await adapter.updateMany({
    model: 'session',
    where: [{ field: 'userId', value: person.id }],
    update: { reauthenticatedAt: new Date(Date.now() - sessionAgeMs) },
  });
}

function reservePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = Number(probe.url.port);
  void probe.stop(true);
  return port;
}

/**
 * Runs Bun with `args` until `stop`, once each of `names` says it listens; it reads only
 * `settings`. Returns the port each said.
 */
async function startEntry(
  names: readonly string[],
  args: readonly string[],
  settings: Readonly<Record<string, string>>,
) {
  const child = Bun.spawn([process.execPath, ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  const portSaidBy = (said: string, name: string) =>
    new RegExp(`^${name}: listening on port (\\d+)$`, 'mu').exec(said)?.[1];
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let said = '';
  while (names.some((name) => portSaidBy(said, name) === undefined)) {
    const { done, value } = await reader.read();
    if (done) break;
    said += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  const ports = new Map(names.map((name) => [name, Number(portSaidBy(said, name))]));
  const silent = names.find((name) => portSaidBy(said, name) === undefined);
  if (silent !== undefined) {
    await stop();
    const reason = `it said ${JSON.stringify(said)} and exited with ${String(child.exitCode)}; its errors are above`;
    throw new PuniToolUnstarted({ details: { tool: silent, reason } });
  }
  const portOf = (name: string) => ports.get(name) ?? 0;
  return { portOf, stop };
}

/** A person's account at a social provider, which knows them by `id` whatever else changes. */
interface PuniProviderAccount {
  readonly id: number;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

/** The provider whose page of approval each host serves. */
const approvingHosts: Readonly<Record<string, string>> = {
  'accounts.google.com': 'google',
  'github.com': 'github',
  'login.microsoftonline.com': 'microsoft',
};

/** The path on the stubs' port where a test publishes a TXT record. */
const txtRecordsPath = '/txt-records';

/**
 * Auth's entry, in a process whose fetches to Google, GitHub and Microsoft the provider stubs
 * answer, and whose TXT lookups the records the test publishes answer. The stubs keep the codes they
 * give out, so the process also serves their approval to the test on a port of its own, which it
 * names before auth does; the test publishes records on that port too. Where `testHosts` name hosts,
 * auth is composed as its entry composes it, with a safe fetch that reaches them, which only a
 * program named as a test host may have.
 */
function authEntryTextOf(testHosts: ReadonlyMap<string, string>): string {
  const importOf = (path: string) => JSON.stringify(path);
  const startAuth =
    testHosts.size === 0
      ? `await import(${importOf(entryFiles.auth)});`
      : `
  const { installSafeFetch } = await import(${importOf(Bun.resolveSync('@puni-monorepo/user-platform-outbound', import.meta.dir))});
  const { createSystemDnsResolver } = await import(${importOf(Bun.resolveSync('@puni-monorepo/user-platform-dns', import.meta.dir))});
  const { composeAuth } = await import(${importOf(entryFiles.authComposition)});
  const outbound = {
    dnsResolver: createSystemDnsResolver(),
    testHosts: new Map(${JSON.stringify([...testHosts])}),
  };
  installSafeFetch(outbound);
  const { http, port } = await composeAuth(process.env, outbound);
  http.listen({ port, reusePort: false });
  process.stdout.write('auth: listening on port ' + String(http.server?.port) + '\\n');`;
  return `
  const { stubProviders } = await import(${importOf(join(import.meta.dir, 'provider-stubs.ts'))});
  const { answerTxtLookupsFrom } = await import(${importOf(join(import.meta.dir, 'browser.ts'))});
  const providers = stubProviders();
  const txtRecords = new Map();
  answerTxtLookupsFrom(txtRecords);
  const approvals = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === ${JSON.stringify(txtRecordsPath)}) {
        const { name, values } = await request.json();
        txtRecords.set(name, values);
        return new Response(null, { status: 204 });
      }
      const { provider, url, account } = await request.json();
      return new Response(providers[provider].approve(url, account).url);
    },
  });
  process.stdout.write('providers: listening on port ' + String(approvals.port) + '\\n');
  ${startAuth}
`;
}

/**
 * Has `node:dns` answer each TXT lookup from `records`, read at the lookup, as the name server of
 * every name: one it holds no record of is missing. Returns what undoes it.
 */
export function answerTxtLookupsFrom(records: ReadonlyMap<string, readonly string[]>): () => void {
  const original: unknown = Reflect.get(dns.promises, 'resolveTxt');
  const answer = (name: string) => {
    const found = records.get(name) ?? [];
    if (found.length > 0) return Promise.resolve(found.map((record) => [record]));
    const missing = Object.assign(new Error(`queryTxt ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
    return Promise.reject(missing);
  };
  Reflect.set(dns.promises, 'resolveTxt', answer);
  return () => {
    Reflect.set(dns.promises, 'resolveTxt', original);
  };
}

/** One client of each social provider, which auth's stubbed providers know by any id. */
function makeSocialClients(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    ['GOOGLE', 'GITHUB', 'MICROSOFT'].flatMap((provider) => [
      [`PUNI_AUTH_${provider}_CLIENT_ID`, randomUUID()],
      [`PUNI_AUTH_${provider}_CLIENT_SECRET`, randomBytes(16).toString('hex')],
    ]),
  );
}

/** The page that posts `back`, a form an identity provider's page sent, as that page would. */
export async function postingPageOf(back: Request): Promise<string> {
  const escape = (text: string) =>
    text.replace(/[&<>"']/gu, (character) => `&#${String(character.charCodeAt(0))};`);
  const fields = [...new URLSearchParams(await back.text())].map(
    ([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`,
  );
  return `<!doctype html><form method="post" action="${escape(back.url)}">${fields.join('')}</form><script>document.forms[0].submit();</script>`;
}

/** Has `signIn` answer each page of `host` that `page` opens, by the way back it returns. */
async function answerSignInPages(
  page: Page,
  host: string,
  signIn: (address: string) => Promise<Request>,
): Promise<void> {
  await page.route(
    (url) => url.hostname === host,
    async (route) => {
      try {
        const back = await signIn(route.request().url());
        await (back.method === 'GET'
          ? route.fulfill({ status: 302, headers: { location: back.url } })
          : route.fulfill({ contentType: 'text/html', body: await postingPageOf(back) }));
      } catch (cause) {
        await route.fulfill({ status: 502, body: describeCause(cause) });
      }
    },
  );
}

/**
 * The fe's server and auth on one origin, each a process of its own entry file: the pages built for
 * production, auth over an empty migrated store of `dialect`, writing its mail to an outbox that
 * `readLinkTokenTo` reads, with Google, GitHub and Microsoft stubbed, whose pages of approval a page
 * reaches through `answerProvidersAs`, and DNS stubbed by the TXT records `publishTxtRecord` sets.
 * Auth reaches the hosts of `testHosts`, each at its address, by plain http too. All of it ends with
 * `close`.
 */
export async function openTestOrigin(
  dialect: 'sqlite' | 'postgres',
  { testHosts = new Map() }: { readonly testHosts?: ReadonlyMap<string, string> } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'puni-fe-'));
  // Apart from the pages, which the fe's server serves.
  const entryDirectory = mkdtempSync(join(tmpdir(), 'puni-auth-entry-'));
  const store = await openTestStore(dialect);
  const started: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const stop of started.reverse()) await stop();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
    rmSync(entryDirectory, { recursive: true, force: true });
  };
  try {
    const build = Bun.spawn([process.execPath, entryFiles.feBuild, directory], {
      stdout: 'ignore',
      stderr: 'inherit',
    });
    if ((await build.exited) !== 0) {
      const reason = `its build exited with ${String(build.exitCode)}; its errors are above`;
      throw new PuniToolUnstarted({ details: { tool: 'fe', reason } });
    }
    const authPort = reservePort();
    const fe = await startEntry(['fe'], [entryFiles.fe], {
      PUNI_FE_PORT: '0',
      PUNI_FE_AUTH_ORIGIN: `http://127.0.0.1:${String(authPort)}`,
      PUNI_FE_ASSETS: directory,
    });
    started.push(fe.stop);
    const origin = `http://localhost:${String(fe.portOf('fe'))}`;
    const { storeConfig } = store;
    const outbox = join(directory, 'outbox');
    // What a page sends as the token of a passed challenge, where it signs up by email.
    const challengeToken = randomBytes(32).toString('base64url');
    // The safe fetch takes test hosts only in a program of this name.
    const authEntry = join(entryDirectory, 'auth.test-host.ts');
    writeFileSync(authEntry, authEntryTextOf(testHosts));
    const auth = await startEntry(['providers', 'auth'], [authEntry], {
      ...makeSocialClients(),
      PUNI_AUTH_URL: origin,
      PUNI_AUTH_PORT: String(authPort),
      PUNI_AUTH_SECRET: randomBytes(32).toString('base64'),
      PUNI_AUTH_SCIM_HASH_SECRET: randomBytes(32).toString('base64'),
      PUNI_SECRET_AUTH__COLUMN_KEY__V1: randomBytes(32).toString('base64'),
      PUNI_AUTH_CHALLENGE_TOKEN: challengeToken,
      PUNI_EMAIL_OUTBOX: outbox,
      ...(storeConfig.dialect === 'postgres'
        ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
        : { PUNI_STORE_FILE: storeConfig.file }),
    });
    started.push(auth.stop);
    /** The link of the last mail sent to `to`. */
    const readLinkTo = async (to: string): Promise<URL> => {
      const sent = (await readFileOutbox(outbox)).filter((message) => message.to === to).at(-1);
      const link = /https?:\/\/\S+/u.exec(sent?.text ?? '')?.[0];
      if (link === undefined) throw new Error(`no mail with a link was sent to ${to}`);
      return new URL(link);
    };
    const readLinkTokenTo = async (to: string): Promise<string> =>
      (await readLinkTo(to)).searchParams.get('token') ?? '';
    const approvals = `http://127.0.0.1:${String(auth.portOf('providers'))}`;
    /** Has `account`'s person approve at each provider's page that `page` opens from now on. */
    const answerProvidersAs = (page: Page, account: PuniProviderAccount) =>
      page.route(
        (url) => url.hostname in approvingHosts,
        async (route) => {
          const url = route.request().url();
          const provider = approvingHosts[new URL(url).hostname];
          const body = JSON.stringify({ provider, url, account });
          const back = await fetch(approvals, { method: 'POST', body });
          const location = await back.text();
          await (back.ok
            ? route.fulfill({ status: 302, headers: { location } })
            : route.fulfill({ status: 502, body: `the stub of ${String(provider)} refused` }));
        },
      );
    /** Makes `values` the TXT records of `name` that auth finds from now on. */
    const publishTxtRecord = async (name: string, values: readonly string[]) => {
      const published = await fetch(`${approvals}${txtRecordsPath}`, {
        method: 'POST',
        body: JSON.stringify({ name, values }),
      });
      if (!published.ok) throw new Error(`the TXT record of ${name} was not published`);
    };
    /**
     * Makes, by auth's routes, a verified account of `email`, signed in on `page` at `returnTo`.
     * Returns its password.
     */
    const signUpAndSignIn = async (
      page: Page,
      { email, returnTo }: { readonly email: string; readonly returnTo: string },
    ): Promise<{ readonly password: string }> => {
      const password = randomBytes(16).toString('hex');
      await page.goto(`${origin}/`);
      const ask = async (path: string, body: object, headers: Record<string, string> = {}) => {
        const status = await page.evaluate(
          async ([to, sent, more]) =>
            (
              await fetch(to, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...more },
                body: JSON.stringify(sent),
              })
            ).status,
          [path, body, headers] as const,
        );
        if (status !== 200) throw new Error(`${path} answered ${String(status)} for ${email}`);
      };
      const name = email.split('@')[0] ?? email;
      await ask(
        '/api/auth/sign-up/email',
        { name, email, password },
        { 'x-challenge-token': challengeToken },
      );
      await ask('/verify-email', { token: await readLinkTokenTo(email), password });
      await page.goto(`${origin}/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
      await page.getByLabel('Email').fill(email);
      // Where SSO is available at the domain, the password is another way.
      const anotherWay = page.getByRole('button', { name: 'Sign in another way' });
      await page.getByLabel('Password').or(anotherWay).waitFor();
      if (await anotherWay.isVisible()) await anotherWay.click();
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.waitForURL((url) => url.pathname === returnTo);
      return { password };
    };
    return {
      origin,
      store,
      challengeToken,
      readLinkTo,
      readLinkTokenTo,
      ageSessions: (asked: { readonly email: string }) => ageSessions(store, asked),
      answerProvidersAs,
      answerSignInPages,
      publishTxtRecord,
      signUpAndSignIn,
      close,
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}
