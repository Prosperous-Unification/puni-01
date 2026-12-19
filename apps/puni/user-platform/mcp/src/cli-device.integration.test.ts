import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateJwkThumbprint, decodeJwt } from 'jose';
import type { PuniTestMcpFlow } from './mcp-flow.test-host';

/** Long enough for both dialects, each with its own auth, mcp process, store and CLI runs. */
const bothDialectsMs = 240_000;
const cliEntry = join(import.meta.dir, '../../../cli/src/entrypoint.ts');
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';

type PuniOpenFlow = (dialect: 'sqlite' | 'postgres') => Promise<PuniTestMcpFlow>;

/** Runs `work` once for each dialect over a flow of its own, which it closes. */
async function runFlows(work: (flow: PuniTestMcpFlow) => Promise<void>): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./mcp-flow.test-host');
  const openMcpFlow: PuniOpenFlow = host.openMcpFlow;
  await host.runOnEachDialect(async (dialect) => {
    const flow = await openMcpFlow(dialect);
    try {
      await work(flow);
    } finally {
      await flow.close();
    }
  });
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/** The text a stream has said so far, and a wait for a pattern in it. */
function watchText(stream: ReadableStream<Uint8Array>) {
  let said = '';
  const decoder = new TextDecoder();
  const ended = (async () => {
    for await (const chunk of stream) said += decoder.decode(chunk, { stream: true });
    return said;
  })();
  let hasEnded = false;
  void ended.then(() => {
    hasEnded = true;
  });
  return {
    ended,
    async waitFor(pattern: RegExp): Promise<RegExpExecArray> {
      for (;;) {
        const found = pattern.exec(said);
        if (found !== null) return found;
        if (hasEnded) throw new Error(`the CLI ended without ${String(pattern)}; it said ${said}`);
        await sleep(50);
      }
    },
  };
}

/** The puni CLI from its entry file, as a process of its own, in an empty directory. */
function startPuni(args: readonly string[], directory: string) {
  const child = Bun.spawn([process.execPath, cliEntry, ...args], {
    cwd: directory,
    env: { PATH: process.env['PATH'] ?? '', HOME: directory },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = watchText(child.stdout);
  const stderr = watchText(child.stderr);
  return {
    stderr,
    finished: async () => ({
      code: await child.exited,
      stdout: await stdout.ended,
      stderr: await stderr.ended,
    }),
  };
}

test(
  '[p10] puni dash auth login, run as a process, completes against a running auth and mcp: it stores only the agent token and its key reference, and calls the mcp app with DPoP',
  async () => {
    await runFlows(async (flow) => {
      const directory = mkdtempSync(join(tmpdir(), 'puni-cli-device-'));
      try {
        // The client an operator registers at auth for the CLI's device requests.
        const created = await flow.ada.browser.ask('POST', '/api/auth/oauth2/create-client', {
          client_name: 'PUNI CLI',
          token_endpoint_auth_method: 'none',
          grant_types: [deviceGrant],
          scope: 'mcp:read mcp:write',
        });
        expect(created.status).toBe(201);
        const { client_id: client } = (await created.json()) as { readonly client_id: string };

        const login = startPuni(
          [
            ...['dash', 'auth', 'login', '--auth', flow.authUrl, '--client', client],
            ...['--resource', flow.dpopResource, '--scope', 'mcp:read'],
            ...['--new-agent', 'Laptop', '--targets', 'org:org-a/mcp:demo'],
            ...['--host-name', 'laptop.example.test', '--directory', directory],
          ],
          directory,
        );
        const [, userCode = ''] = await login.stderr.waitFor(/confirm the code (\S+)\.\n/u);

        // Ada sees the request the CLI made, and approves it from her fresh session.
        const shown = await flow.ada.browser.ask('GET', `/device-requests/${userCode}`);
        expect(await shown.json()).toMatchObject({
          status: 'pending',
          client,
          organization: 'org-a',
          scopes: ['mcp:read'],
          targets: ['org:org-a/mcp:demo'],
          newAgentName: 'Laptop',
          claimedHostName: 'laptop.example.test',
        });
        const approved = await flow.ada.browser.ask(
          'POST',
          `/device-requests/${userCode}/approval`,
        );
        expect([approved.status, await approved.json()]).toEqual([200, { status: 'approved' }]);

        const credentialPath = join(directory, 'credential.json');
        const loggedIn = await login.finished();
        expect(loggedIn).toMatchObject({
          code: 0,
          stdout: expect.stringContaining(
            `Stored the agent token for ${flow.dpopResource} in ${credentialPath}`,
          ) as string,
        });

        // Only the agent token and where its key is: no person token, refresh token or key.
        const keyPath = join(directory, 'agent-key.jwk');
        const credential = JSON.parse(readFileSync(credentialPath, 'utf8')) as {
          readonly token: string;
          readonly key: string;
        };
        expect(Object.keys(credential).sort()).toEqual(['key', 'token']);
        expect(credential.key).toBe(keyPath);
        expect(statSync(credentialPath).mode & 0o777).toBe(0o600);
        expect(statSync(keyPath).mode & 0o777).toBe(0o600);
        const { kty, crv, x, y } = JSON.parse(readFileSync(keyPath, 'utf8')) as {
          readonly [member in 'kty' | 'crv' | 'x' | 'y']: string;
        };
        const claims = decodeJwt(credential.token);
        expect(claims).toMatchObject({
          aud: flow.dpopResource,
          sub_profile: 'ai_agent',
          act: { sub: flow.ada.person.id },
          cnf: { jkt: await calculateJwkThumbprint({ kty, crv, x, y }) },
        });

        const called = await startPuni(
          ['dash', 'auth', 'call', 'whoami', '--directory', directory],
          directory,
        ).finished();
        expect(called.code).toBe(0);
        expect(JSON.parse(called.stdout)).toEqual({
          sub: claims.sub,
          subProfile: 'ai_agent',
          person: flow.ada.person.id,
          organization: 'org-a',
        });
        // The resource takes the token only with a proof of its key.
        const asBearer = await fetch(flow.dpopResource, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${credential.token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(asBearer.status).toBe(401);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  },
  bothDialectsMs,
);
