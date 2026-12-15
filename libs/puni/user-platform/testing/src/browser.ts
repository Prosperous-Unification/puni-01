import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import { PuniToolUnstarted } from '@puni-monorepo/shared-service';
import { PuniPublicCallsMade } from './failures';
import { isLocalHost } from './local-hosts';
import { openTestStore } from './stores';

const root = new URL('../../../../../', import.meta.url).pathname;
const entryFiles = {
  auth: join(root, 'apps/puni/user-platform/auth/src/main.ts'),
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
    close: async (): Promise<void> => {
      await browser.close();
      if (refused.length > 0) throw new PuniPublicCallsMade({ details: { calls: refused } });
    },
  };
}

function reservePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = Number(probe.url.port);
  void probe.stop(true);
  return port;
}

/** Runs `file` with Bun until `stop`, once it says it listens; it reads only `settings`. */
async function startEntry(name: string, file: string, settings: Readonly<Record<string, string>>) {
  const child = Bun.spawn([process.execPath, file], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let said = '';
  while (!said.includes('\n')) {
    const { done, value } = await reader.read();
    if (done) break;
    said += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  const port = new RegExp(`^${name}: listening on port (\\d+)$`, 'mu').exec(said)?.[1];
  if (port === undefined) {
    await stop();
    const reason = `it said ${JSON.stringify(said)} and exited with ${String(child.exitCode)}; its errors are above`;
    throw new PuniToolUnstarted({ details: { tool: name, reason } });
  }
  return { port: Number(port), stop };
}

/**
 * The fe's server and auth on one origin, each a process of its own entry file: the pages built for
 * production, auth over an empty migrated store of `dialect`, writing its mail to an outbox that
 * `readLinkTokenTo` reads. All of it ends with `close`.
 */
export async function openTestOrigin(dialect: 'sqlite' | 'postgres') {
  const directory = mkdtempSync(join(tmpdir(), 'puni-fe-'));
  const store = await openTestStore(dialect);
  const started: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const stop of started.reverse()) await stop();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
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
    const fe = await startEntry('fe', entryFiles.fe, {
      PUNI_FE_PORT: '0',
      PUNI_FE_AUTH_ORIGIN: `http://127.0.0.1:${String(authPort)}`,
      PUNI_FE_ASSETS: directory,
    });
    started.push(fe.stop);
    const origin = `http://localhost:${String(fe.port)}`;
    const { storeConfig } = store;
    const outbox = join(directory, 'outbox');
    // What a page sends as the token of a passed challenge, where it signs up by email.
    const challengeToken = randomBytes(32).toString('base64url');
    const auth = await startEntry('auth', entryFiles.auth, {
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
    const readLinkTokenTo = async (to: string): Promise<string> => {
      const sent = (await readFileOutbox(outbox)).filter((message) => message.to === to).at(-1);
      const link = /https?:\/\/\S+/u.exec(sent?.text ?? '')?.[0];
      if (link === undefined) throw new Error(`no mail with a link was sent to ${to}`);
      return new URL(link).searchParams.get('token') ?? '';
    };
    return { origin, store, challengeToken, readLinkTokenTo, close };
  } catch (cause) {
    await close();
    throw cause;
  }
}
