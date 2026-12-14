import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import type { PuniTestRequestOutcome } from './main.test-host';

async function makeSettings(): Promise<Record<string, string>> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createTestStorePath, makeTestSettings } = await import('./auth.test-host');
  return { ...makeTestSettings(createTestStorePath()), PUNI_AUTH_PORT: '0' };
}

/** Auth's entry file as a process of its own, once it serves, which fetches what it is asked to. */
async function startAuth() {
  const answers: ((answer: PuniTestRequestOutcome) => void)[] = [];
  const preload = join(import.meta.dir, 'main.test-host.ts');
  const main = join(import.meta.dir, 'main.ts');
  const auth = Bun.spawn([process.execPath, '--preload', preload, main], {
    env: { PATH: process.env['PATH'] ?? '', ...(await makeSettings()) },
    stdout: 'pipe',
    stderr: 'inherit',
    ipc: (answer: PuniTestRequestOutcome) => answers.shift()?.(answer),
  });
  onTestFinished(async () => {
    auth.kill();
    await auth.exited;
  });
  const { value } = await auth.stdout.getReader().read();
  expect(new TextDecoder().decode(value)).toStartWith('auth: listening on port ');
  return {
    ask: (address: string) =>
      new Promise<PuniTestRequestOutcome>((resolve) => {
        answers.push(resolve);
        auth.send(address);
      }),
  };
}

test('[p10] the entry file installs the safe fetch: a request to a private address reaches no server', async () => {
  const reached: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: ({ url }) => {
      reached.push(new URL(url).pathname);
      return new Response('reached');
    },
  });
  onTestFinished(() => server.stop(true));
  const origin = `http://127.0.0.1:${String(server.port)}`;
  expect(await (await fetch(`${origin}/from-the-test`)).text()).toBe('reached');

  const { ask } = await startAuth();
  for (const host of ['127.0.0.1', 'localhost']) {
    const { refused } = (await ask(`http://${host}:${String(server.port)}/from-auth`)) as {
      readonly refused?: string;
    };
    expect(refused).toContain(
      `a request to ${host} is refused: it is at an address that is not public`,
    );
  }
  expect(reached).toEqual(['/from-the-test']);
});
