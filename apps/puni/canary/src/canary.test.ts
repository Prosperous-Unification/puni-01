import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const build = {
  version: '2026.12.14-a05afce5',
  commit: 'a05afce5d1c24f7a8b90e1f2a3b4c5d6e7f80912',
};

/** The canary as its image holds it, with `build` put in; removed after the test. */
async function buildInScratch(build: { readonly version: string; readonly commit: string }) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its modules exist
  const { buildCanary } = await import('./build');
  const out = mkdtempSync(join(tmpdir(), 'puni-canary-'));
  onTestFinished(() => {
    rmSync(out, { recursive: true, force: true });
  });
  return buildCanary(build, out);
}

/** The canary started by `command`, with only `settings`, its output read as text. */
function startCanary(command: readonly string[], settings: Readonly<Record<string, string>>) {
  const [, ...args] = command;
  const canary = Bun.spawn([process.execPath, ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  onTestFinished(async () => {
    canary.kill();
    await canary.exited;
  });
  return canary;
}

test('[p20] the canary answers, needs its environment and ends on SIGTERM', async () => {
  const built = await buildInScratch(build);

  for (const [settings, said] of [
    [{}, 'the setting PUNI_ENVIRONMENT is not given; set it to dev0, stag or prod'],
    [{ PUNI_ENVIRONMENT: 'staging' }, 'the setting PUNI_ENVIRONMENT names no environment; set'],
  ] as const) {
    const refused = startCanary(built, { ...settings, PORT: '0' });
    expect(await refused.exited).toBe(1);
    expect(await new Response(refused.stdout).text()).toBe('');
    expect(await new Response(refused.stderr).text()).toStartWith(`canary cannot start: ${said}`);
  }

  const canary = startCanary(built, { PUNI_ENVIRONMENT: 'stag', PORT: '0' });
  const output = canary.stdout.getReader();
  const { value } = await output.read();
  const started = new TextDecoder().decode(value);
  const port = /^canary 2026\.12\.14-a05afce5 \(stag\): listening on port (\d+)\n$/u.exec(started);
  expect([started, port === null]).toEqual([started, false]);
  const origin = `http://127.0.0.1:${port?.[1] ?? ''}`;

  const health = await fetch(`${origin}/health`);
  expect([health.status, await health.text()]).toEqual([200, 'ok\n']);
  const version = await fetch(`${origin}/version`);
  expect([version.status, await version.json()]).toEqual([200, { ...build, environment: 'stag' }]);
  expect((await fetch(`${origin}/elsewhere`)).status).toBe(404);

  canary.kill('SIGTERM');
  expect(await canary.exited).toBe(0);
  expect(canary.signalCode).toBeNull();
  const { value: stopped } = await output.read();
  expect(new TextDecoder().decode(stopped)).toBe('canary: stopped\n');
});

test('[p20] a canary started without its version and commit does not start', async () => {
  const [, , main = ''] = await buildInScratch(build);
  const canary = startCanary(['bun', main], { PUNI_ENVIRONMENT: 'stag', PORT: '0' });
  expect(await canary.exited).toBe(1);
  expect(await new Response(canary.stderr).text()).toStartWith(
    'canary cannot start: it was started without its version and commit; ',
  );
});

// Hosted qualification range fixture.
