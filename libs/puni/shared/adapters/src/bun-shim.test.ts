import { afterEach, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { servicesRunVariables } from '@puni-monorepo/shared-test-services';

/** In milliseconds: each case starts a few bun processes on a possibly loaded host. */
const processCaseLimit = 30_000;

/** The adapter, imported here so that its absence fails these tests rather than their file. */
async function bunShims(stateDirectory: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createBunShims } = await import('./bun-shim.repository');
  return createBunShims({ hostState: { directory: () => stateDirectory } });
}

const scratches: string[] = [];

afterEach(() => {
  for (const directory of scratches.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface PuniStubbedHost {
  readonly scratch: string;
  readonly state: string;
  readonly realBun: string;
  readonly cliEntrypoint: string;
}

/**
 * A scratch host with a stub real bun and a stub CLI. The stub real bun hands the shim and the CLI
 * to this test's own bun, so they run; any other call it answers with the words it was given, as
 * the stub CLI does, each with the lease scope it saw, then exits with STUB_EXIT.
 */
function stubbedHost(realBunName = 'bun'): PuniStubbedHost {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-bun-shim-test-'));
  scratches.push(scratch);
  const state = join(scratch, 'state', 'puni');
  const recorder = join(scratch, 'recorder.ts');
  writeFileSync(
    recorder,
    `console.log(JSON.stringify({ by: process.argv[2], argv: process.argv.slice(3), scope: process.env[${JSON.stringify(servicesRunVariables.leaseScope)}] ?? null }));
process.exit(Number(process.env['STUB_EXIT'] ?? '0'));
`,
  );
  const cliEntrypoint = join(scratch, 'cli.ts');
  writeFileSync(cliEntrypoint, `await import(${JSON.stringify(recorder)});\n`);
  const realBun = join(scratch, 'real', realBunName);
  mkdirSync(join(scratch, 'real'));
  writeFileSync(
    realBun,
    `#!/bin/sh
case "$1" in
  */shims/bun) exec "${process.execPath}" "$@" ;;
  "${cliEntrypoint}") shift; exec "${process.execPath}" "${recorder}" cli "$@" ;;
esac
exec "${process.execPath}" "${recorder}" real-bun "$@"
`,
    { mode: 0o755 },
  );
  return { scratch, state, realBun, cliEntrypoint };
}

interface PuniShimRun {
  readonly exitCode: number;
  readonly stderr: string;
  readonly recorded: {
    readonly by: string;
    readonly argv: readonly string[];
    readonly scope: string | null;
  };
}

/** Runs `shim` with `args`, the marker variables as `marker` gives them and no others. */
function runShim(
  shim: string,
  args: readonly string[],
  marker: { readonly target?: string; readonly leaseScope?: string; readonly stubExit?: number },
): PuniShimRun {
  const marked: readonly string[] = Object.values(servicesRunVariables);
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !marked.includes(name)) environment[name] = value;
  }
  if (marker.target !== undefined) environment[servicesRunVariables.target] = marker.target;
  if (marker.leaseScope !== undefined) {
    environment[servicesRunVariables.leaseScope] = marker.leaseScope;
  }
  if (marker.stubExit !== undefined) environment['STUB_EXIT'] = String(marker.stubExit);
  const run = Bun.spawnSync([shim, ...args], { env: environment, stdout: 'pipe', stderr: 'pipe' });
  const stdout = run.stdout.toString();
  return {
    exitCode: run.exitCode,
    stderr: run.stderr.toString(),
    recorded:
      stdout.trim() === ''
        ? { by: 'nobody', argv: [], scope: null }
        : (JSON.parse(stdout) as PuniShimRun['recorded']),
  };
}

test(
  '[p10] under the marker the shim wraps bun test in services run',
  async () => {
    const host = stubbedHost();
    const directory = (await bunShims(host.state)).writeBunShim(host);
    const shim = join(directory, 'bun');

    expect(runShim(shim, ['test', 'a.test.ts'], { target: 'scratch' }).recorded).toEqual({
      by: 'cli',
      argv: [
        'dash',
        'ops',
        'services',
        'run',
        '--target',
        'scratch',
        '--',
        host.realBun,
        'test',
        'a.test.ts',
      ],
      scope: null,
    });
    const asGiven = { by: 'real-bun', argv: ['test', 'a.test.ts'], scope: null };
    expect(
      runShim(shim, ['test', 'a.test.ts'], { target: 'scratch', leaseScope: 'command' }).recorded,
    ).toEqual({ ...asGiven, scope: 'command' });
    expect(runShim(shim, ['test', 'a.test.ts'], {}).recorded).toEqual(asGiven);
    expect(
      runShim(shim, ['run', 'build.ts', '--', 'test'], { target: 'scratch' }).recorded,
    ).toEqual({ by: 'real-bun', argv: ['run', 'build.ts', '--', 'test'], scope: null });
  },
  processCaseLimit,
);

test(
  '[p20] the shim passes the exit code through and names a missing real bun',
  async () => {
    const host = stubbedHost();
    const shim = join((await bunShims(host.state)).writeBunShim(host), 'bun');
    expect(runShim(shim, ['run', 'build.ts'], { stubExit: 7 }).exitCode).toBe(7);
    expect(runShim(shim, ['test'], { target: 'scratch', stubExit: 7 }).exitCode).toBe(7);

    rmSync(host.realBun);
    const missing = runShim(shim, ['test'], {});
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain(host.realBun);
  },
  processCaseLimit,
);

test(
  '[p20] the shim is owner-only, outside the worktree, and rewritten when the real bun moves',
  async () => {
    const host = stubbedHost();
    const shims = await bunShims(host.state);
    const directory = shims.writeBunShim(host);
    expect(directory).toBe(join(host.state, 'shims'));
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, 'bun')).mode & 0o777).toBe(0o700);

    const moved = join(host.scratch, 'real', 'bun-moved');
    writeFileSync(moved, readFileSync(host.realBun), { mode: 0o755 });
    shims.writeBunShim({ ...host, realBun: moved });
    const shim = readFileSync(join(directory, 'bun'), 'utf8');
    expect(shim.split('\n')[0]).toBe(`#!/usr/bin/env ${moved}`);
    expect(shim).not.toContain(`${host.realBun}"`);
    expect(runShim(join(directory, 'bun'), ['test', 'a.test.ts'], {}).recorded.argv).toEqual([
      'test',
      'a.test.ts',
    ]);
  },
  processCaseLimit,
);

test('[p20] a real bun the shim cannot fix in it is refused, naming its path', async () => {
  const host = stubbedHost();
  const shims = await bunShims(host.state);
  throws(() => shims.writeBunShim({ ...host, realBun: 'bun' }), {
    message: 'the bun shim cannot be written with "bun": the real bun is not an absolute path',
  });
  const gone = join(host.scratch, 'gone', 'bun');
  throws(() => shims.writeBunShim({ ...host, realBun: gone }), {
    message: `the bun shim cannot be written with ${JSON.stringify(gone)}: no real bun is there`,
  });
  const spaced = stubbedHost('my bun');
  throws(() => shims.writeBunShim(spaced), {
    message: `the bun shim cannot be written with ${JSON.stringify(spaced.realBun)}: the real bun holds a space or an =, which the shim's first line cannot carry`,
  });
});
