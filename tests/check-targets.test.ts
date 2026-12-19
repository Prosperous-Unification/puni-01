import { describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { smokeTests } from '@puni-monorepo/burokrat-check';
// eslint-disable-next-line @nx/enforce-module-boundaries -- scripts/workspace.ts loads this library lazily only so that its other tasks run without installed dependencies; these tests run with them installed
import {
  readPinnedService,
  serviceVariables,
  servicesRunVariables,
} from '@puni-monorepo/shared-test-services';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

const scratchDirectories = removeScratchDirectoriesAfterEach();

const root = new URL('../', import.meta.url).pathname;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function field(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== 'object' || current === null || !(key in current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function readStrings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error(`${JSON.stringify(value)} is not an array`);
  return value.map((entry) => {
    if (typeof entry !== 'string') throw new Error(`${JSON.stringify(entry)} is not a string`);
    return entry;
  });
}

const nx = readJson('nx.json');
const checkInputs = readStrings(field(nx, 'namedInputs', 'puniBurCheck'));
const sharedGlobals = readStrings(field(nx, 'namedInputs', 'sharedGlobals'));
const defaultInputs = readStrings(field(nx, 'namedInputs', 'default'));

function listProjectFiles(): string[] {
  const child = Bun.spawnSync(
    [
      'git',
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      ':(glob)**/project.json',
    ],
    { cwd: root },
  );
  if (child.exitCode !== 0) throw new Error(`git ls-files failed: ${child.stderr.toString()}`);
  return child.stdout
    .toString()
    .split('\0')
    .filter((path) => path !== '');
}

/** A project-relative pattern as a positive glob, or a negated one prefixed with `!`. */
function project(input: string): string {
  return input.replace('{projectRoot}/', '');
}

/** Whether `path` matches `inputs` the way Nx reads them: some positive glob, and no negated one. */
function matchesInput(inputs: readonly string[], path: string): boolean {
  const globs = inputs.map((input) => input.replace('{workspaceRoot}/', ''));
  const included = globs.filter((glob) => !glob.startsWith('!'));
  const excluded = globs.filter((glob) => glob.startsWith('!')).map((glob) => glob.slice(1));
  return (
    included.some((glob) => new Bun.Glob(glob).match(path)) &&
    !excluded.some((glob) => new Bun.Glob(glob).match(path))
  );
}

describe('puni-bur-check targets', () => {
  test('[p10] the target default runs the scoped check for the project, cached', () => {
    const target = field(nx, 'targetDefaults', 'puni-bur-check');
    expect(field(target, 'cache')).toBe(true);
    expect(field(target, 'options', 'command')).toBe(
      'bun apps/puni/cli/src/entrypoint.ts burokrat check --project {projectName}',
    );
    expect(field(target, 'inputs')).toEqual([
      'default',
      'puniBurCheck',
      { projects: 'puni-cli', input: 'checkerSource' },
      { projects: 'puni-cli', dependencies: true, input: 'checkerSource' },
    ]);
  });

  test('[p20] a project check is cached on what it reads outside its project, .gitattributes among them', () => {
    expect(field(nx, 'namedInputs', 'puniBurCheck')).toEqual([
      '{workspaceRoot}/puni.json',
      '{workspaceRoot}/**/.gitignore',
      '{workspaceRoot}/**/.gitattributes',
      '{workspaceRoot}/.bun-version',
    ]);
  });

  test.each(listProjectFiles())('[p20] %s declares the target', (path) => {
    expect(field(readJson(path), 'targets', 'puni-bur-check')).toBeDefined();
  });

  test('[p20] the root package.json adds no script targets, which would make workspace run nx recursively', () => {
    expect(field(readJson('package.json'), 'nx', 'includedScripts')).toEqual([]);
    expect(Object.keys(field(readJson('project.json'), 'targets') ?? {})).toEqual([
      'test',
      'lint',
      'typecheck',
      'puni-bur-check',
      'puni-bur-links',
      'lint-shared',
      'lint-burokrat',
      'lint-user-platform',
      'lint-rest',
    ]);
  });

  test('[p20] Nx infers project edges from imports, so no project declares implicit dependencies', () => {
    expect(field(nx, 'pluginsConfig', '@nx/js', 'analyzeSourceFiles')).toBe(true);
    const declaring = listProjectFiles().filter(
      (path) => field(readJson(path), 'implicitDependencies') !== undefined,
    );
    expect(declaring).toEqual([]);
  });

  test('[p20] test helpers are not production inputs', () => {
    expect(readStrings(field(nx, 'namedInputs', 'production'))).toEqual([
      'default',
      '!{projectRoot}/**/*.test.ts',
      '!{projectRoot}/**/*.test.tsx',
      '!{projectRoot}/**/*.test-host.ts',
    ]);
  });

  test('[p20] the cross-project links check runs uncached over the whole workspace', () => {
    const links = field(readJson('project.json'), 'targets', 'puni-bur-links');
    expect(field(links, 'cache')).toBe(false);
    expect(field(links, 'options', 'command')).toBe(
      'bun apps/puni/cli/src/entrypoint.ts burokrat check --cross-project-links',
    );
  });

  test('[p20] only the root project overrides the target inputs', () => {
    const overriding = listProjectFiles().filter(
      (path) => field(readJson(path), 'targets', 'puni-bur-check', 'inputs') !== undefined,
    );
    expect(overriding).toEqual(['project.json']);
  });

  test('[p20] every project check reads its own files and the shared globals', () => {
    expect(defaultInputs).toContain('{projectRoot}/**/*');
    expect(defaultInputs).toContain('sharedGlobals');
    for (const path of ['package.json', 'bun.lock', 'tsconfig.base.json']) {
      expect(matchesInput(sharedGlobals, path)).toBe(true);
    }
  });

  /**
   * The checker is the CLI and every library it depends on. It reaches each project's check as a
   * project-scoped input rather than a workspace-root glob, so a change to one library touches only
   * the projects whose results it can change, while any change to checker source still re-runs
   * every check.
   */
  test('[p20] every project check reads the checker source, puni.json, every .gitignore and the Bun version', () => {
    const checkerSource = readStrings(field(nx, 'namedInputs', 'checkerSource'));
    const cli = readJson('apps/puni/cli/package.json');
    expect(field(cli, 'bin', 'puni')).toBe('src/entrypoint.ts');
    for (const path of ['package.json', 'src/main.ts', 'src/rules/history.rule.ts']) {
      expect([path, matchesInput(checkerSource.map(project), path)]).toEqual([path, true]);
    }
    for (const path of ['src/check.test.ts', 'src/check.test-host.ts', 'NOTES.md']) {
      expect([path, matchesInput(checkerSource.map(project), path)]).toEqual([path, false]);
    }
    for (const path of [
      'puni.json',
      '.gitignore',
      'libs/puni/burokrat/check/.gitignore',
      '.bun-version',
    ]) {
      expect([path, matchesInput(checkInputs, path)]).toEqual([path, true]);
    }
  });

  /**
   * The root project's check judges the map, which reads every project's `project.json` and the
   * existence of the file each names to read first, so a change to any file of a project can
   * change its verdict: renaming a `readFirst` file breaks `index.read-first`.
   */
  test('[p20] the root project check reads its own files, every project under apps/ and libs/, and nx.json', () => {
    const inputs = readStrings(
      field(readJson('project.json'), 'targets', 'puni-bur-check', 'inputs'),
    );
    expect(inputs).toEqual([
      'default',
      'puniBurCheck',
      '{workspaceRoot}/apps/**/*',
      '{workspaceRoot}/libs/**/*',
      '{workspaceRoot}/nx.json',
    ]);
    for (const path of [
      'libs/puni/dash/ops/src/node-shell.feature.ts',
      'apps/puni/cli/project.json',
    ]) {
      expect([path, matchesInput(inputs, path)]).toEqual([path, true]);
    }
    expect(field(readJson('project.json'), 'name')).toBe('workspace');
  });
});

const workflowText = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const workflow: unknown = Bun.YAML.parse(workflowText);

/** The `run` script of the step named `name` in the job `job` of the CI workflow. */
function readStepScript(job: string, name: string): string {
  const steps = field(workflow, 'jobs', job, 'steps');
  if (!Array.isArray(steps)) throw new Error(`the CI job ${job} has no steps`);
  const script = field(
    steps.find((step: unknown) => field(step, 'name') === name),
    'run',
  );
  if (typeof script !== 'string') throw new Error(`the CI job ${job} has no step ${name}`);
  return script;
}

function ciArgs(job: string, step: string): string[] {
  const task = /^bun scripts\/ci\.ts ([\w-]+)$/u.exec(readStepScript(job, step))?.[1];
  if (task === undefined) throw new Error(`the CI step ${step} does not invoke a Bun task`);
  return [join(root, 'scripts/ci.ts'), task];
}

function workspaceArgs(name: string): string[] {
  const script = field(readJson('package.json'), 'scripts', name);
  if (typeof script !== 'string' || !/^bun scripts\/workspace\.ts [\w: -]+$/u.test(script)) {
    throw new Error(`the package script ${name} does not invoke a Bun task`);
  }
  return [process.execPath, join(root, 'scripts/workspace.ts'), ...script.split(' ').slice(2)];
}

function writeBunStub(path: string, code: string): void {
  writeFileSync(path, `#!${process.execPath}\n${code}\n`, { mode: 0o755 });
}

/**
 * Runs the time-budget step of the gate part `part` `elapsed` seconds after its clock started, with `date`
 * fixed in the subprocess.
 */
function runTimeBudget(part: string, elapsed: number) {
  const parts = field(workflow, 'jobs', 'part', 'strategy', 'matrix', 'include');
  if (!Array.isArray(parts)) throw new Error('the CI job part has no matrix');
  const budget = field(
    parts.find((entry: unknown) => field(entry, 'part') === part),
    'budget',
  );
  if (typeof budget !== 'number') throw new Error(`the gate part ${part} has no budget`);
  const dir = scratchDirectories.createDirectory('puni-time-budget-');
  const clock = join(dir, 'clock.ts');
  writeFileSync(clock, `Date.now = () => ${String((1000 + elapsed) * 1000)};\n`);
  const child = Bun.spawnSync(
    [process.execPath, '--preload', clock, ...ciArgs('part', 'time budget')],
    {
      env: {
        GATE_STARTED: '1000',
        GATE_MINUTES: String(field(workflow, 'jobs', 'part', 'env', 'GATE_MINUTES')),
        GATE_BUDGET: String(budget),
        GATE_PART: part,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

describe('[p10] hosted checks partitions', () => {
  const job = field(workflow, 'jobs', 'part');
  const matrix = field(job, 'strategy', 'matrix', 'include');
  const steps = field(job, 'steps');
  if (!Array.isArray(matrix) || !Array.isArray(steps))
    throw new Error('missing part matrix or steps');
  const partitions = matrix.filter((entry: unknown) =>
    String(field(entry, 'part')).startsWith('checks'),
  );
  const scripts = field(readJson('package.json'), 'scripts');
  const inexpensive = ['gate:commits', 'bun:check', 'gate:format', 'gate:dead-code'];

  function parts(command: string): string[] {
    const script = /^bun run ([\w:-]+)$/u.exec(command)?.[1];
    if (!script) throw new Error(`invalid matrix command ${command}`);
    const body = field(scripts, script);
    if (typeof body !== 'string') throw new Error(`missing package script ${script}`);
    const driver = 'bun scripts/workspace.ts gate ';
    return body.startsWith(driver)
      ? body
          .slice(driver.length)
          .split(' ')
          .flatMap((part) => parts(`bun run ${part}`))
      : [script];
  }

  test('the hosted PR rows run each local obligation once and only checks owns the whole check', () => {
    expect(workspaceArgs('gate:checks:affected').slice(3)).toEqual([
      ...inexpensive,
      'gate:projects',
    ]);
    expect(field(scripts, 'gate:projects')).toBe('nx affected -t puni-bur-check puni-bur-links');
    const whole = [...inexpensive.slice(1), 'gate:repository'];
    expect(workspaceArgs('gate:checks').slice(3)).toEqual(whole);
    expect(field(scripts, 'gate:repository')).toBe(
      'bun apps/puni/cli/src/entrypoint.ts burokrat check',
    );
    const reference = field(
      matrix.find((entry: unknown) => field(entry, 'part') === 'test'),
      'checks-reference',
    );
    expect(reference).toBe('bun run gate:checks:affected');
    const affectedParts = partitions.flatMap((entry: unknown) =>
      parts(String(field(entry, 'affected'))),
    );
    expect(affectedParts.sort()).toEqual(
      [
        ...inexpensive,
        'gate:projects:rest',
        'gate:projects:shared',
        'gate:projects:user-platform',
        'gate:projects:links',
      ].sort(),
    );
    expect(field(scripts, 'gate:projects:links')).toBe('nx affected -t puni-bur-links');
    for (const entry of partitions) {
      const command = String(field(entry, 'whole'));
      if (field(entry, 'part') === 'checks') {
        expect(command).toBe('bun run gate:checks');
        expect(parts(command)).toEqual(whole);
      } else {
        expect(parts(command)).toEqual(['gate:checks:covered']);
        const child = Bun.spawnSync(command.split(' '), { cwd: root });
        expect(child.exitCode).toBe(0);
        expect(child.stdout.toString()).toContain('checks row runs the whole repository check');
      }
    }
  });

  test('every partition dispatches the verified PR range or its whole command under the same clock', () => {
    const start = steps.findIndex(
      (step: unknown) => field(step, 'run') === 'bun scripts/ci.ts start',
    );
    const part = steps.findIndex(
      (step: unknown) => field(step, 'run') === 'bun scripts/ci.ts part',
    );
    const setup = steps.slice(0, start);
    expect(
      setup.some(
        (step: unknown) =>
          String(field(step, 'uses')).startsWith('actions/checkout@') &&
          field(step, 'with', 'fetch-depth') === 0,
      ),
    ).toBe(true);
    expect(
      setup.some((step: unknown) => field(step, 'run') === 'bun install --frozen-lockfile'),
    ).toBe(true);
    expect(start).toBeGreaterThan(-1);
    expect(part).toBe(start + 1);
    expect(field(steps[part + 1], 'run')).toBe('bun scripts/ci.ts time-budget');
    expect(field(steps[part], 'timeout-minutes')).toBe('${{ fromJSON(env.GATE_MINUTES) }}');
    expect(field(steps[part], 'env')).toEqual({
      NX_BASE: '${{ github.event.pull_request.base.sha }}',
      GATE_WHOLE: '${{ matrix.whole }}',
      GATE_AFFECTED: '${{ matrix.affected }}',
      CHECKS_REFERENCE: '${{ matrix.checks-reference }}',
    });
    expect(field(job, 'env', 'GATE_PART')).toBe('${{ matrix.part }}');
    expect(field(job, 'strategy', 'fail-fast')).toBe(false);
    expect(field(job, 'strategy', 'matrix', 'exclude')).toBeUndefined();
    const names = partitions.map((entry: unknown) => field(entry, 'part'));
    expect(names.length).toBeGreaterThan(1);
    expect(new Set(names).size).toBe(names.length);
    expect(field(job, 'if')).toBe("github.event_name != 'push' || github.ref == 'refs/heads/main'");
    expect(field(workflow, 'jobs', 'gate', 'continue-on-error')).toBeUndefined();
    const gateSteps = field(workflow, 'jobs', 'gate', 'steps');
    expect(
      Array.isArray(gateSteps) &&
        gateSteps.every(
          (step: unknown) =>
            field(step, 'continue-on-error') === undefined && field(step, 'if') === undefined,
        ),
    ).toBe(true);
    expect(field(job, 'continue-on-error')).toBeUndefined();
    expect(steps.filter((step: unknown) => field(step, 'continue-on-error') !== undefined)).toEqual(
      [],
    );
    for (const step of steps.slice(start)) expect(field(step, 'if')).toBeUndefined();

    const bin = scratchDirectories.createDirectory('puni-checks-dispatch-');
    for (const tool of ['git', 'bun'])
      writeBunStub(
        join(bin, tool),
        `console.log(${JSON.stringify(tool)} + ' ' + Bun.argv.slice(2).join(' '));`,
      );
    const scan = steps.filter(
      (step: unknown) => field(step, 'run') === 'bun scripts/ci.ts merge-group',
    );
    expect(scan).toHaveLength(1);
    expect(steps.indexOf(scan[0])).toBeLessThan(start);
    expect(scan[0]).toMatchObject({
      if: "github.event_name == 'merge_group' && matrix.part == 'checks'",
      env: { MERGE_GROUP_BASE: '${{ github.event.merge_group.base_sha }}' },
    });
    const secrets = Bun.spawnSync(
      [process.execPath, ...ciArgs('part', 'secrets in the merge group')],
      { env: { PATH: bin, MERGE_GROUP_BASE: 'base' } },
    );
    expect(secrets.exitCode).toBe(0);
    expect(secrets.stdout.toString().trim().split('\n')).toEqual([
      'git cat-file -e base^{commit}',
      'bun run puni burokrat check --commits base..HEAD',
    ]);
    for (const entry of partitions) {
      expect(field(entry, 'budget')).toBe(92);
      for (const event of ['pull_request', 'merge_group', 'push']) {
        const affected = String(field(entry, 'affected'));
        const whole = String(field(entry, 'whole'));
        const child = Bun.spawnSync([process.execPath, ...ciArgs('part', '${{ matrix.part }}')], {
          env: {
            PATH: bin,
            GITHUB_EVENT_NAME: event,
            NX_BASE: 'base',
            GATE_AFFECTED: affected,
            GATE_WHOLE: whole,
          },
        });
        expect(child.exitCode).toBe(0);
        expect(child.stdout.toString().trim().split('\n')).toEqual(
          event === 'pull_request' ? ['git cat-file -e base^{commit}', affected] : [whole],
        );
      }
    }
  });
});

describe('[p10] the CI workflow', () => {
  test('runs for pushes to main, pull requests and the merge queue', () => {
    const triggers = /^on:\n((?: {2}.*\n)+)/mu.exec(workflowText)?.[1] ?? '';
    expect(triggers.match(/^ {2}[a-z_]+:/gmu)).toEqual([
      '  push:',
      '  pull_request:',
      '  merge_group:',
    ]);
  });

  test('the branch smoke task sends the changed paths to the smoke gate', () => {
    const bin = scratchDirectories.createDirectory('puni-ci-smoke-');
    writeBunStub(
      join(bin, 'git'),
      `const args = Bun.argv.slice(2).join(' ');
if (args === 'merge-base origin/main after') console.log('merge-base');
else if (args === '-c core.quotePath=false diff --no-renames --name-only merge-base after') console.log('path with spaces.ts');
else process.exitCode = 1;`,
    );
    writeBunStub(
      join(bin, 'bun'),
      `if ('bun ' + Bun.argv.slice(2).join(' ') !== ${JSON.stringify(`${smokeTests.run} --stdin`)}) process.exitCode = 1;
else console.log(await Bun.stdin.text());`,
    );
    const child = Bun.spawnSync([process.execPath, join(root, 'scripts/ci.ts'), 'smoke'], {
      env: { PATH: bin, NX_BASE: '0'.repeat(40), NX_HEAD: 'after' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe('path with spaces.ts\n\n');
  });

  test('a gate part within its budget passes; one past it fails, naming the part', () => {
    expect(field(workflow, 'jobs', 'part', 'env', 'GATE_MINUTES')).toBe(2);
    expect(field(workflow, 'jobs', 'part', 'env', 'GATE_BUDGET')).toBe('${{ matrix.budget }}');
    for (const [part, budget] of [
      ['checks', 92],
      ['build', 92],
      ['lint', 110],
      ['lint-shared', 110],
      ['lint-burokrat', 110],
      ['lint-user-platform', 110],
      ['test', 125],
      ['test-shared', 92],
      ['test-burokrat', 92],
      ['test-user-platform', 92],
      ['test-cli-1', 92],
      ['test-cli-2', 92],
      ['ui', 92],
      ['infra-lint', 92],
      ['postgres', 92],
    ] as const) {
      expect(runTimeBudget(part, budget)).toEqual({
        exitCode: 0,
        stdout: `gate part ${part} took ${String(budget)} s of its ${String(budget)} s budget\n`,
        stderr: '',
      });
      expect(runTimeBudget(part, budget + 1)).toEqual({
        exitCode: 1,
        stdout: '',
        stderr: `error: gate part ${part} took ${String(budget + 1)} s, over its budget of ${String(budget)} s, under its 2-minute cap; make the part faster or split it\n`,
      });
    }
  });

  test('the gate job, the check main requires, waits for every part and fails unless all passed', () => {
    expect(field(workflow, 'jobs', 'gate', 'needs')).toContain('part');
    expect(field(workflow, 'jobs', 'gate', 'if')).toBe(
      "always() && (github.event_name != 'push' || github.ref == 'refs/heads/main')",
    );
    // Where that skips it, its name is not the required check's, which GitHub would take as passed.
    expect(field(workflow, 'jobs', 'gate', 'name')).toBe(
      "${{ github.event_name == 'push' && github.ref != 'refs/heads/main' && 'gate (branch push)' || 'gate' }}",
    );
    for (const [ending, exitCode] of [
      ['success', 0],
      ['failure', 1],
      ['cancelled', 1],
      ['skipped', 1],
    ] as const) {
      const child = Bun.spawnSync([process.execPath, ...ciArgs('gate', 'gate result')], {
        env: { PARTS: ending, INTEGRATION_NEEDED: 'true', INTEGRATION: 'success' },
        stderr: 'pipe',
      });
      expect([ending, child.exitCode]).toEqual([ending, exitCode]);
    }
  });

  test('the gate job runs its result task with no node_modules, as on a runner that installed none', () => {
    const bare = scratchDirectories.createDirectory('puni-ci-bare-');
    copyFileSync(join(root, 'scripts/ci.ts'), join(bare, 'ci.ts'));
    copyFileSync(join(root, 'bunfig.toml'), join(bare, 'bunfig.toml'));
    const runResult = (parts: string) => {
      const child = Bun.spawnSync([process.execPath, 'ci.ts', 'result'], {
        cwd: bare,
        env: {
          PARTS: parts,
          INTEGRATION_NEEDED: 'true',
          INTEGRATION: 'success',
          PATH: process.env['PATH'] ?? '',
        },
        stderr: 'pipe',
      });
      return { exitCode: child.exitCode, stderr: child.stderr.toString() };
    };
    expect(runResult('success')).toEqual({ exitCode: 0, stderr: '' });
    const failed = runResult('failure');
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain('the gate parts ended failure');
  });
});

const betterAuthPackages = [
  'better-auth',
  '@better-auth/drizzle-adapter',
  '@better-auth/oauth-provider',
  '@better-auth/passkey',
  '@better-auth/scim',
  '@better-auth/sso',
] as const;
const betterAuthVersion = /^1\.7\.30$/u;

/** The packages of the auth system and the one version, or the exact versions, each may have. */
const authPins: Readonly<Record<string, RegExp>> = {
  ...Object.fromEntries(betterAuthPackages.map((name) => [name, betterAuthVersion])),
  'drizzle-orm': /^0\.45\.\d+$/u,
  // The stable line drizzle releases beside drizzle-orm 0.45, under a version of its own.
  'drizzle-kit': /^0\.31\.\d+$/u,
  elysia: /^\d+\.\d+\.\d+$/u,
  jose: /^\d+\.\d+\.\d+$/u,
};

/** The auth packages the published puni loads itself: `puni dash auth` signs its proofs with jose. */
const cliRuntimePackages: ReadonlySet<string> = new Set(['jose']);

/**
 * What is wrong with the auth system's pins in `manifest`, each problem naming its package. They
 * are devDependencies because the published puni takes the root `dependencies` as its own, and
 * puni reaches no other part of the user platform; a package of `cliRuntimePackages` is a
 * dependency instead, pinned there.
 */
function listAuthPinProblems(manifest: unknown): string[] {
  const listed = [
    ...Object.keys(field(manifest, 'dependencies') ?? {}),
    ...Object.keys(field(manifest, 'devDependencies') ?? {}),
  ].filter((name) => name.startsWith('@better-auth/'));
  return [...new Set([...Object.keys(authPins), ...listed])].flatMap((name) => {
    const [pinnedIn, notIn] = cliRuntimePackages.has(name)
      ? (['dependencies', 'devDependencies'] as const)
      : (['devDependencies', 'dependencies'] as const);
    const version = field(manifest, pinnedIn, name);
    const exact = authPins[name] ?? betterAuthVersion;
    return [
      ...(typeof version === 'string' && exact.test(version)
        ? []
        : [`${name} is ${String(version)} in ${pinnedIn}, not ${String(exact)}`]),
      ...(field(manifest, notIn, name) === undefined
        ? []
        : [
            notIn === 'dependencies'
              ? `${name} is in dependencies, which the published puni installs`
              : `${name} is in devDependencies too, beside its pin in dependencies`,
          ]),
    ];
  });
}

describe('[p30] versions', () => {
  test('bun-types, a dependency for the globals doc comments link, is the Bun of .bun-version', () => {
    const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim();
    expect(field(readJson('package.json'), 'dependencies', 'bun-types')).toBe(pinned);
  });

  test('better-auth, Drizzle, Elysia and jose are each pinned to one exact version', () => {
    const manifest = readJson('package.json') as Record<string, unknown>;
    expect(listAuthPinProblems(manifest)).toEqual([]);

    const development = field(manifest, 'devDependencies') as Record<string, string>;
    const runtime = field(manifest, 'dependencies') as Record<string, string>;
    const withPin = (name: string, version: string | undefined) =>
      cliRuntimePackages.has(name)
        ? { devDependencies: development, dependencies: { ...runtime, [name]: version } }
        : { dependencies: runtime, devDependencies: { ...development, [name]: version } };
    const refusedPackages = (changed: unknown) =>
      listAuthPinProblems(changed).map((problem) => problem.split(' ')[0]);
    for (const name of Object.keys(authPins)) {
      const pinned = (cliRuntimePackages.has(name) ? runtime : development)[name] ?? '';
      for (const version of [undefined, `^${pinned}`, `~${pinned}`, `>=${pinned}`, 'latest']) {
        expect(refusedPackages(withPin(name, version))).toEqual([name]);
      }
    }
    for (const name of [...betterAuthPackages, '@better-auth/stripe']) {
      expect(refusedPackages(withPin(name, '1.7.29'))).toEqual([name]);
    }
    expect(
      refusedPackages({ ...manifest, dependencies: { ...runtime, elysia: '1.4.32' } }),
    ).toEqual(['elysia']);
    expect(
      refusedPackages({ ...manifest, devDependencies: { ...development, jose: runtime['jose'] } }),
    ).toEqual(['jose']);
  });
});

/**
 * Runs the root package script `name` in a scratch directory holding `.bun-version`
 * as `pin` (none when undefined), with `bun` a stub whose `bun --revision` prints `revision` and
 * whose other calls are recorded and pass.
 */
function runBunScript(name: string, pin: string | undefined, revision: string) {
  const directory = scratchDirectories.createDirectory('puni-bun-version-');
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  const calls = join(directory, 'calls');
  if (pin !== undefined) writeFileSync(join(directory, '.bun-version'), `${pin}\n`);
  writeBunStub(
    join(bin, 'bun'),
    `import { appendFileSync } from 'node:fs';
if (Bun.argv[2] === '--revision') console.log(${JSON.stringify(revision)});
else appendFileSync(${JSON.stringify(calls)}, Bun.argv.slice(2).join(' ') + '\\n');`,
  );
  const child = Bun.spawnSync(workspaceArgs(name), {
    cwd: directory,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const pinPath = join(directory, '.bun-version');
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    ran: existsSync(calls) ? readFileSync(calls, 'utf8') : '',
    pin: existsSync(pinPath) ? readFileSync(pinPath, 'utf8') : undefined,
  };
}

/**
 * CI runs the Bun of `.bun-version`. Locally the gate fails only on an older Bun, whose missing
 * features the code may use; a newer one passes, saying how to adopt it in one step.
 */
describe('[p20] the Bun version check', () => {
  test('both checks scripts run it before formatting and dead-code checks', () => {
    for (const name of ['gate:checks', 'gate:checks:affected']) {
      expect(workspaceArgs(name).join(' ')).toContain('bun:check gate:format gate:dead-code');
    }
  });

  test('the Bun of .bun-version passes quietly', () => {
    expect(runBunScript('bun:check', '1.4.5', '1.4.5+d457f5d0d')).toMatchObject({
      exitCode: 0,
      stderr: '',
    });
  });

  test('a newer Bun passes, naming bun run bun:pin', () => {
    expect(runBunScript('bun:check', '1.4.9', '1.4.10+d457f5d0d')).toMatchObject({
      exitCode: 0,
      stderr:
        'bun: this Bun 1.4.10 is newer than 1.4.9 in .bun-version; adopt it with bun run bun:pin\n',
    });
  });

  test('a newer prerelease passes, saying bun:pin waits for a release', () => {
    expect(runBunScript('bun:check', '1.4.5', '1.4.6-canary.1+d457f5d0d')).toMatchObject({
      exitCode: 0,
      stderr:
        'bun: this Bun 1.4.6-canary.1 is a prerelease, newer than 1.4.5 in .bun-version; bun run bun:pin pins only a release, which bun upgrade --stable installs\n',
    });
  });

  test('an older Bun fails, naming .bun-version, both versions and the fix', () => {
    expect(runBunScript('bun:check', '1.4.10', '1.4.9+d457f5d0d')).toMatchObject({
      exitCode: 1,
      stderr:
        'error: this Bun 1.4.9 is older than 1.4.10 in .bun-version, whose features the code may use; install Bun 1.4.10 or newer, as with bun upgrade\n',
    });
  });

  test('without .bun-version it fails, naming it', () => {
    expect(runBunScript('bun:check', undefined, '1.4.5+d457f5d0d')).toMatchObject({
      exitCode: 1,
      stderr: 'error: .bun-version is missing; bun run bun:pin writes this Bun into it\n',
    });
  });

  test('bun:pin pins a released Bun in .bun-version and bun-types', () => {
    expect(runBunScript('bun:pin', '1.4.5', '1.4.6+d457f5d0d')).toEqual({
      exitCode: 0,
      stdout:
        "bun:pin: .bun-version and bun-types are now Bun 1.4.6\nbun:pin: the nodes run the same Bun: set bun in infra/ansible/versions.json to 1.4.6, with the checksum of bun-linux-x64.zip from the release's SHASUMS256.txt\n",
      stderr: '',
      ran: 'add --exact bun-types@1.4.6\n',
      pin: '1.4.6\n',
    });
  });

  test('bun:pin refuses a prerelease, changing nothing', () => {
    expect(runBunScript('bun:pin', '1.4.5', '1.4.6-canary.1+d457f5d0d')).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'error: this Bun 1.4.6-canary.1 is a prerelease; bun:pin pins only a released Bun, which bun upgrade --stable installs\n',
      ran: '',
      pin: '1.4.5\n',
    });
  });
});

/**
 * The postgres part runs the run stores contract, the round journal's with it, every test of the
 * user platform's store and the one of the stores its testing library opens, against a PostgreSQL
 * service no other part starts, pinned by digest as the actions are.
 */
describe('[p20] the postgres part', () => {
  const parts = field(workflow, 'jobs', 'part', 'strategy', 'matrix', 'include');
  const named = (Array.isArray(parts) ? parts : []).filter(
    (entry: unknown) => field(entry, 'postgres') !== undefined,
  );

  test('alone names a postgres:17-alpine image pinned by digest, which the service starts', () => {
    expect(named.map((entry: unknown) => field(entry, 'part'))).toEqual(['postgres']);
    const image = field(named[0], 'postgres');
    expect(image).toMatch(
      /^public\.ecr\.aws\/docker\/library\/postgres:17-alpine@sha256:[0-9a-f]{64}$/u,
    );
    expect(field(workflow, 'jobs', 'integration', 'services', 'postgres', 'image')).toBe(image);
    expect(field(workflow, 'jobs', 'part', 'services', 'postgres', 'image')).toBe(
      "${{ matrix.postgres || '' }}",
    );
  });

  test('runs the contract, whole and affected, with PUNI_TEST_POSTGRES_URL naming the service', () => {
    expect([field(named[0], 'whole'), field(named[0], 'affected')]).toEqual([
      'bun run gate:test:postgres',
      'bun run gate:test:postgres',
    ]);
    expect(workspaceArgs('gate:test:postgres').at(-1)).toBe('test-postgres');
    const args = ciArgs('part', 'set up the gate part');
    const directory = scratchDirectories.createDirectory('puni-ci-postgres-');
    for (const gatePart of ['test', 'postgres']) {
      const envFile = join(directory, gatePart);
      const child = Bun.spawnSync([process.execPath, ...args], {
        env: { GATE_PART: gatePart, GITHUB_ENV: envFile },
      });
      expect(child.stderr.toString()).toBe('');
      expect(child.exitCode).toBe(0);
      const settings = readFileSync(envFile, 'utf8').split('\n');
      expect(settings.filter((setting) => setting.startsWith('PUNI_TEST_POSTGRES_URL='))).toEqual(
        gatePart === 'postgres'
          ? ['PUNI_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres']
          : [],
      );
    }
  });

  test('runs the run stores contract and the whole store library, so a later store test is in it', () => {
    const bin = scratchDirectories.createDirectory('puni-postgres-step-');
    writeBunStub(join(bin, 'bun'), "console.log(Bun.argv.slice(2).join(' '));");
    const child = Bun.spawnSync(workspaceArgs('gate:test:postgres'), {
      env: { PATH: bin, PUNI_TEST_POSTGRES_URL: 'postgres://postgres@127.0.0.1:1/none' },
    });
    expect(child.exitCode).toBe(0);
    const paths = child.stdout.toString().trim().split(' ').slice(2);
    expect(paths).toEqual([
      'libs/puni/shared/testing/src/run-stores-contract.test.ts',
      'libs/puni/shared/testing/src/empty-postgres-schema.test.ts',
      'libs/puni/user-platform/store/src',
      'libs/puni/user-platform/testing/src/stores.test.ts',
    ]);
    expect(paths.filter((path) => !existsSync(join(root, path)))).toEqual([]);
  });

  test('without PUNI_TEST_POSTGRES_URL it fails, naming it', () => {
    const child = Bun.spawnSync(workspaceArgs('gate:test:postgres'), {
      env: { PATH: '/usr/bin:/bin' },
      stderr: 'pipe',
    });
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain(
      'PUNI_TEST_POSTGRES_URL: set PUNI_TEST_POSTGRES_URL to a PostgreSQL database its tests may empty',
    );
  });
});

/** The partitions' directories whose projects, when affected, make a pull request need the job. */
const integrationProjects = [
  'libs/puni/user-platform/*',
  'apps/puni/user-platform/*',
  'libs/puni/ui/*',
  'apps/puni/ui/*',
].join(',');

/** Runs the CI step `step` of `job` with `bunx` and `git` stubs, one of which prints `projects`. */
function runIntegrationStep(
  job: string,
  step: string,
  {
    event = 'pull_request',
    projects = '[]',
    base = 'base',
  }: { event?: string; projects?: string; base?: string } = {},
) {
  const bin = scratchDirectories.createDirectory('puni-ci-integration-');
  const calls = join(bin, 'calls');
  const output = join(bin, 'output');
  for (const tool of ['bunx', 'git']) {
    writeBunStub(
      join(bin, tool),
      `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, [${JSON.stringify(tool)}, ...Bun.argv.slice(2)].join(' ') + '\\n');
if (Bun.argv[2] === 'cat-file' && Bun.argv[4] !== 'base^{commit}') process.exit(1);
if (Bun.argv[4] === 'show') console.log(${JSON.stringify(projects)});`,
    );
  }
  const child = Bun.spawnSync([process.execPath, ...ciArgs(job, step)], {
    env: { PATH: bin, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output, NX_BASE: base },
    stderr: 'pipe',
  });
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
  return {
    exitCode: child.exitCode,
    stderr: child.stderr.toString(),
    ran: read(calls).split('\n').filter(Boolean),
    output: read(output),
  };
}

const integrationJob = field(workflow, 'jobs', 'integration');
const expectedCoordinates = ['sqlite', 'postgres'].flatMap((dialect) =>
  ['auth-1', 'auth-2', 'rest'].map((partition) => ({ dialect, partition })),
);

/** Expand the workflow's matrix axes and remove rows matched by a partial exclusion. */
function integrationCoordinates() {
  const matrix = field(integrationJob, 'strategy', 'matrix') as Record<string, unknown>;
  const { exclude = [], ...axes } = matrix;
  let rows: Record<string, string>[] = [{}];
  for (const [axis, values] of Object.entries(axes)) {
    rows = rows.flatMap((row) => readStrings(values).map((value) => ({ ...row, [axis]: value })));
  }
  if (!Array.isArray(exclude)) throw new Error('expected a list of matrix exclusions');
  return rows.filter(
    (row) =>
      !exclude.some((entry: Record<string, string>) =>
        Object.entries(entry).every(([axis, value]) => row[axis] === value),
      ),
  );
}

/** Resolve the matrix equality guards and substitutions used by the integration steps. */
function integrationCommands(row: Record<string, string>) {
  const steps = field(integrationJob, 'steps');
  if (!Array.isArray(steps)) throw new Error('expected integration steps');
  return steps.flatMap((step: unknown) => {
    expect(field(step, 'continue-on-error')).toBeUndefined();
    const condition = field(step, 'if');
    if (condition !== undefined) {
      if (typeof condition !== 'string') throw new Error('expected a matrix condition');
      const match = /^matrix\.(\w+) == '([^']+)'$/u.exec(condition);
      if (!match?.[1]) throw new Error(`unexpected integration condition ${condition}`);
      if (row[match[1]] !== match[2]) return [];
    }
    const run = field(step, 'run');
    return typeof run === 'string'
      ? [run.replaceAll(/\$\{\{ matrix\.(\w+) \}\}/gu, (_, axis: string) => row[axis] ?? '')]
      : [];
  });
}

describe('[p10] the integration job', () => {
  test('The effective workflow runs six distinct required commands', () => {
    expect(field(integrationJob, 'strategy', 'fail-fast')).toBe(false);
    expect(field(integrationJob, 'continue-on-error')).toBeUndefined();
    expect(field(integrationJob, 'timeout-minutes')).toBe(20);
    const rows = integrationCoordinates();
    for (const coordinate of expectedCoordinates) expect(rows).toContainEqual(coordinate);
    expect(rows).toHaveLength(expectedCoordinates.length);
    expect(field(integrationJob, 'name')).toBe(
      'integration ${{ matrix.dialect }} ${{ matrix.partition }}',
    );
    for (const row of expectedCoordinates) {
      const { dialect, partition } = row;
      const commands = integrationCommands(row);
      const partitionCommand = `bun scripts/ci.ts integration-partition ${dialect} ${partition}`;
      expect(commands).toEqual([
        'bun install --frozen-lockfile',
        'bun scripts/ci.ts provision-admission',
        'bun scripts/ci.ts check-integration-fixtures',
        ...(partition === 'rest' ? ['bun scripts/ci.ts chromium'] : []),
        partitionCommand,
      ]);
    }
    const steps = field(integrationJob, 'steps');
    expect(
      (Array.isArray(steps) ? steps : [])
        .filter((step: unknown) => field(step, 'if') !== undefined)
        .map((step: unknown) => field(step, 'run')),
    ).toEqual(['bun scripts/ci.ts chromium']);
  });

  test('Each partition receives its fixture and browser prerequisites', () => {
    expect(field(integrationJob, 'runs-on')).toBe('ubuntu-latest');
    expect(field(readJson('package.json'), 'devDependencies', 'playwright')).toMatch(
      /^\d+\.\d+\.\d+$/u,
    );
    const files = { exists: existsSync, readText: (path: string) => readFileSync(path, 'utf8') };
    const runId = crypto.randomUUID();
    for (const service of ['postgres', 'keycloak'] as const) {
      const pin = readPinnedService(files, root, service, runId);
      expect(pin.image).toMatch(/@sha256:[a-f0-9]{64}$/u);
      expect(pin.options[0]).toBe('--health-cmd');
      expect(pin.url.hostname).toBe('127.0.0.1');
      expect(field(integrationJob, 'services', service, 'ports')).toEqual([
        `127.0.0.1:${pin.url.port}:${pin.containerPort}`,
      ]);
      if (service === 'postgres') {
        expect(pin.options[1]).toContain('pg_isready --username postgres');
        expect(pin.settings).toContain('POSTGRES_HOST_AUTH_METHOD=trust');
        expect([pin.url.protocol, pin.url.username, pin.url.pathname, pin.containerPort]).toEqual([
          'postgres:',
          'postgres',
          '/postgres',
          '5432',
        ]);
      } else {
        expect(pin.options[1]).toContain('/health/ready');
        expect(pin.image).toMatch(/^quay\.io\/keycloak\/keycloak:\d+\.\d+\.\d+@sha256:/u);
        expect(pin.command).toEqual(['start-dev']);
        expect(pin.settings).toContain('KC_HEALTH_ENABLED=true');
        expect(pin.settings).toContain(`KC_BOOTSTRAP_ADMIN_USERNAME=${pin.url.username}`);
        expect(pin.settings).toContain(`KC_BOOTSTRAP_ADMIN_PASSWORD=${runId}`);
        expect(pin.url.password).toBe(runId);
        expect(pin.containerPort).toBe('8080');
      }
    }
    const browserRows = integrationCoordinates().filter((row) =>
      integrationCommands(row).includes('bun scripts/ci.ts chromium'),
    );
    expect(browserRows).toEqual(
      expectedCoordinates.filter(({ partition }) => partition === 'rest'),
    );
    expect(runIntegrationStep('integration', 'install Chromium')).toMatchObject({
      exitCode: 0,
      ran: ['bunx --no-install playwright install --with-deps --only-shell chromium'],
    });
    for (const row of integrationCoordinates()) {
      expect(integrationCommands(row).slice(0, 3)).toEqual([
        'bun install --frozen-lockfile',
        'bun scripts/ci.ts provision-admission',
        'bun scripts/ci.ts check-integration-fixtures',
      ]);
    }
    const args = ciArgs('integration', 'check fixture variables');
    const variables = Object.values(serviceVariables);
    const env = Object.fromEntries(variables.map((name) => [name, runId]));
    expect(Bun.spawnSync([process.execPath, ...args], { env }).exitCode).toBe(0);
    for (const missing of variables) {
      const child = Bun.spawnSync([process.execPath, ...args], {
        env: { ...env, [missing]: '', PATH: '' },
      });
      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toBe(`error: set ${missing}\n`);
      expect(child.stdout.toString()).toBe('');
    }
  });

  test('Event decisions and aggregate results account for the full matrix', () => {
    const eligible = "github.event_name != 'push' || github.ref == 'refs/heads/main'";
    expect(field(workflow, 'jobs', 'integration-needed', 'if')).toBe(eligible);
    expect(field(workflow, 'jobs', 'gate', 'if')).toBe(`always() && (${eligible})`);
    expect(field(workflow, 'jobs', 'gate', 'needs')).toEqual([
      'part',
      'integration-needed',
      'integration',
    ]);
    expect(field(integrationJob, 'needs')).toBe('integration-needed');
    expect(field(integrationJob, 'if')).toBe("needs.integration-needed.outputs.needed == 'true'");
    const steps = field(workflow, 'jobs', 'gate', 'steps');
    expect(field(Array.isArray(steps) ? steps.at(-1) : undefined, 'env')).toEqual({
      PARTS: '${{ needs.part.result }}',
      INTEGRATION_NEEDED: '${{ needs.integration-needed.outputs.needed }}',
      INTEGRATION: '${{ needs.integration.result }}',
    });
    expect(field(workflow, 'jobs', 'integration-needed', 'if')).toBe(
      field(workflow, 'jobs', 'part', 'if'),
    );
    expect(field(workflow, 'jobs', 'integration-needed', 'outputs', 'needed')).toBe(
      '${{ steps.decide.outputs.needed }}',
    );
    const decisionSteps = field(workflow, 'jobs', 'integration-needed', 'steps');
    expect(
      Array.isArray(decisionSteps) &&
        decisionSteps.find((step: unknown) => field(step, 'id') === 'decide'),
    ).toMatchObject({
      env: { NX_BASE: '${{ github.event.pull_request.base.sha }}' },
      run: 'bun scripts/ci.ts integration-needed',
    });
    const decide = (event: string, projects: string) =>
      runIntegrationStep('integration-needed', 'decide', { event, projects });
    for (const event of ['push', 'merge_group']) {
      expect(decide(event, '[]')).toMatchObject({ output: 'needed=true\n', ran: [] });
    }
    expect(decide('pull_request', '["puni-user-platform-domain"]')).toEqual({
      exitCode: 0,
      stderr: '',
      ran: [
        'git cat-file -e base^{commit}',
        `bunx --no-install nx show projects --affected --json --projects=${integrationProjects}`,
      ],
      output: 'needed=true\n',
    });
    expect(decide('pull_request', '[]').output).toBe('needed=false\n');
    expect(decide('pull_request', '{}')).toMatchObject({ exitCode: 1, output: '' });

    for (const base of ['', 'unavailable']) {
      const decision = runIntegrationStep('integration-needed', 'decide', { base });
      expect(decision.exitCode).toBe(1);
      expect(decision.output).toBe('');
      expect(decision.ran.some((call) => call.startsWith('bunx'))).toBe(false);
    }
    for (const needed of ['true', 'false', '']) {
      for (const ending of ['success', 'skipped', 'failure', 'cancelled']) {
        const child = Bun.spawnSync([process.execPath, ...ciArgs('gate', 'gate result')], {
          env: { PARTS: 'success', INTEGRATION_NEEDED: needed, INTEGRATION: ending },
        });
        const passes =
          (needed === 'true' && ending === 'success') ||
          (needed === 'false' && ending === 'skipped');
        expect([needed, ending, child.exitCode]).toEqual([needed, ending, passes ? 0 : 1]);
      }
    }
    // A successful decision selects the entire matrix whose result the gate reads.
    for (const [event, projects, expected] of [
      ['pull_request', '["puni-ui-kit"]', expectedCoordinates],
      ['pull_request', '[]', []],
      ['merge_group', '[]', expectedCoordinates],
      ['push', '[]', expectedCoordinates],
    ] as const) {
      const decision = decide(event, projects);
      expect(decision.exitCode).toBe(0);
      const selected = decision.output === 'needed=true\n' ? integrationCoordinates() : [];
      expect(selected).toHaveLength(expected.length);
      for (const coordinate of expected) expect(selected).toContainEqual(coordinate);
    }
  });

  test('a change to the job or its script affects every project with a target it runs', () => {
    for (const target of ['test-integration', 'test-browser']) {
      const defaults = field(nx, 'targetDefaults', target);
      expect(readStrings(field(defaults, 'inputs'))).toContain('integrationGate');
      expect(field(defaults, 'cache')).toBe(false);
    }
    expect(readStrings(field(nx, 'namedInputs', 'integrationGate'))).toEqual([
      '{workspaceRoot}/.github/workflows/ci.yml',
      '{workspaceRoot}/scripts/ci.ts',
      '{workspaceRoot}/scripts/workspace.ts',
      '{workspaceRoot}/libs/puni/dash/ui/src/**/*',
    ]);
  });
});

test("[p20] the integration job runs the kit's browser tests in an installed Chromium, and the gate job needs it for a ui change", () => {
  const kit = 'libs/puni/ui/kit/project.json';
  expect([kit, field(readJson(kit), 'targets', 'test-browser')]).toEqual([kit, {}]);
  expect(field(nx, 'targetDefaults', 'test-browser', 'options')).toEqual({
    command:
      'bun scripts/workspace.ts test-target . bun apps/puni/cli/src/entrypoint.ts dash ui test-browser {projectName}',
    env: { CLAUDECODE: '0', AGENT: '0' },
  });

  const scripts = Object.entries(
    (field(readJson('package.json'), 'scripts') ?? {}) as Readonly<Record<string, string>>,
  );
  expect(scripts.filter(([, script]) => script.includes('gate:integration'))).toEqual([
    ['gate:integration', 'bun scripts/workspace.ts gate:integration'],
  ]);
  const bin = scratchDirectories.createDirectory('puni-integration-targets-');
  const calls = join(bin, 'calls');
  writeBunStub(
    join(bin, 'bunx'),
    `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, Bun.argv.slice(2).join(' ') + '\\n');`,
  );
  const gate = Bun.spawnSync([...workspaceArgs('gate:integration'), 'sqlite'], {
    env: { PATH: `${bin}:/usr/bin:/bin` },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(gate.exitCode).toBe(0);
  expect(readFileSync(calls, 'utf8')).toContain('nx run-many -t test-integration test-browser ');

  expect(field(workflow, 'jobs', 'gate', 'needs')).toContain('integration');
  expect(
    runIntegrationStep('integration-needed', 'decide', { projects: '["puni-ui-kit"]' }),
  ).toEqual({
    exitCode: 0,
    stderr: '',
    ran: [
      'git cat-file -e base^{commit}',
      `bunx --no-install nx show projects --affected --json --projects=${integrationProjects}`,
    ],
    output: 'needed=true\n',
  });
  const gateInputs = readStrings(field(nx, 'namedInputs', 'integrationGate'));
  for (const path of [
    'libs/puni/dash/ui/src/browser-tests.resource.ts',
    'libs/puni/dash/ui/src/test-browser.command.ts',
  ]) {
    expect([path, matchesInput(gateInputs, path)]).toEqual([path, true]);
  }
});

/**
 * An integration test reads services and a browser test Chromium, which no gate part has. A file
 * of either kind in a project without the target would run nowhere, and one that its project's
 * `test` target, or a shard of it such as `test-1`, does not leave out would run in the gate.
 */
describe('[p20] integration and browser tests', () => {
  interface TestProject {
    readonly path: string;
    readonly targets: unknown;
  }

  /**
   * The commands `target` names, where Nx reads them: `command` beside the options, which it takes
   * before `options.command`, then that one, then `options.commands`.
   */
  function listOwnCommands(target: unknown): readonly string[] {
    const command = field(target, 'command') ?? field(target, 'options', 'command');
    if (command !== undefined) return [[command].flat().map(String).join(' ')];
    const commands = field(target, 'options', 'commands');
    if (!Array.isArray(commands)) return [];
    return commands.map((entry: unknown) => String(field(entry, 'command') ?? entry));
  }

  /** The commands `target` runs, as it is and under each of its configurations. */
  function listCommands(target: unknown): readonly string[] {
    const configurations = Object.values(field(target, 'configurations') ?? {});
    return [target, ...configurations.map((options: unknown) => ({ options }))].flatMap(
      listOwnCommands,
    );
  }

  /** The targets of `targets` that the gate may run and whose `bun test` would run a `suffix` file. */
  function findTargetsRunning(suffix: string, targets: unknown): readonly string[] {
    const { test: ownTest, ...others } = (targets ?? {}) as Readonly<Record<string, unknown>>;
    const testDefault = field(nx, 'targetDefaults', 'test');
    const test = [
      ...(listOwnCommands(ownTest).length === 0 ? listOwnCommands(testDefault) : []),
      ...listCommands(ownTest),
    ];
    const runs = Object.entries(others)
      .filter(([name]) => name !== 'test-integration' && name !== 'test-browser')
      .map(([name, target]) => ({
        name,
        commands: listCommands(target).filter((command) => /\bbun test\b/u.test(command)),
      }));
    return [{ name: 'test', commands: test }, ...runs]
      .filter(({ commands }) =>
        commands.some((command) => !command.includes(`--path-ignore-patterns='**/*${suffix}'`)),
      )
      .map(({ name }) => name);
  }

  /** What is wrong with how `projects` run the integration and browser tests among `files`. */
  function judgeSeparateTests(
    files: readonly string[],
    projects: readonly TestProject[],
  ): readonly string[] {
    return files.flatMap((file) => {
      const [suffix, kind] = /\.(integration|browser)\.test\.tsx?$/u.exec(file) ?? [];
      if (suffix === undefined || kind === undefined) return [];
      const owner = projects.find(({ path }) => file.startsWith(`${dirname(path)}/`));
      if (owner === undefined) return [`${file}: no project holds it`];
      const target = `test-${kind}`;
      return [
        ...(field(owner.targets, target) === undefined
          ? [`${file}: ${owner.path} declares no ${target} target`]
          : []),
        ...findTargetsRunning(suffix, owner.targets).map(
          (name) => `${file}: the ${name} target of ${owner.path} does not leave it out`,
        ),
      ];
    });
  }

  test('each is run by its own target and left out of the test target of its project', () => {
    const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard'], { cwd: root });
    if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
    const projects = listProjectFiles().map((path) => ({
      path,
      targets: field(readJson(path), 'targets'),
    }));
    expect(judgeSeparateTests(listed.stdout.toString().split('\n'), projects)).toEqual([]);
  });

  test('one its project would not run, or would run in the gate, is found', () => {
    const fe = 'apps/fe/project.json';
    const file = 'apps/fe/src/shell.browser.test.ts';
    const judge = (targets: unknown) => judgeSeparateTests([file], [{ path: fe, targets }]);
    expect(judge({ test: {}, 'test-browser': {} })).toEqual([]);
    expect(judge({ test: {}, 'test-integration': {} })).toEqual([
      `${file}: ${fe} declares no test-browser target`,
    ]);
    const command = 'bun test src';
    const leavingOut = `${command} --path-ignore-patterns='**/*.browser.test.ts'`;
    const placements: Readonly<Record<string, (run: string) => unknown>> = {
      command: (run) => ({ command: run }),
      'options.command': (run) => ({ options: { command: run } }),
      'options.commands': (run) => ({ options: { commands: [run] } }),
      'options.commands as objects': (run) => ({ options: { commands: [{ command: run }] } }),
      'a configuration': (run) => ({ configurations: { smoke: { command: run } } }),
    };
    for (const [placement, makeTarget] of Object.entries(placements)) {
      const judgeTest = (run: string) => judge({ test: makeTarget(run), 'test-browser': {} });
      expect([placement, judgeTest(command)]).toEqual([
        placement,
        [`${file}: the test target of ${fe} does not leave it out`],
      ]);
      expect([placement, judgeTest(leavingOut)]).toEqual([placement, []]);
    }
    expect(judge({ test: {}, 'test-1': { command }, 'test-browser': { command } })).toEqual([
      `${file}: the test-1 target of ${fe} does not leave it out`,
    ]);
    expect(judgeSeparateTests([file], [])).toEqual([`${file}: no project holds it`]);
  });
});

/**
 * Every Nx `test`, `test-integration` and `test-browser` command, in nx.json's defaults and in each
 * project that declares its own, and puni-cli's shards, is `bun scripts/workspace.ts test-target
 * <directory> <today's command>`. Nx runs test targets in parallel and several suites empty the
 * same schemas, so with PUNI_TEST_SERVICES_TARGET set each target process runs under
 * `puni dash ops services run` and holds a lease of its own; with it unset or empty the target
 * runs exactly today's command, so the gate and CI are unchanged.
 */
describe('Nx test targets and the services marker', () => {
  const taskPrefix = 'bun scripts/workspace.ts test-target';
  const entrypoint = join(root, 'apps/puni/cli/src/entrypoint.ts');
  const testDefault =
    "bun test src --timeout=20000 --path-ignore-patterns='**/*.integration.test.ts' --path-ignore-patterns='**/*.browser.test.ts'";
  const ownLibraryTest = 'bun test src --timeout=20000 --pass-with-no-tests';
  /** What `gate:smoke` has Nx append to each test command, and the words a shell makes of it. */
  const appended = "--test-name-pattern='\\[smoke\\] ' --pass-with-no-tests";
  const appendedWords: Readonly<Record<string, readonly string[]>> = {
    '': [],
    [appended]: ['--test-name-pattern=\\[smoke\\] ', '--pass-with-no-tests'],
  };

  interface PinnedCommand {
    /** Where the command is configured: a file, its target and the configuration, if any. */
    readonly at: string;
    readonly configured: unknown;
    /** `{projectRoot}` or `.`, the directory the task runs today's command in. */
    readonly directory: string;
    readonly today: string;
    /** The project whose root and name Nx fills in. */
    readonly project: { readonly root: string; readonly name: string };
  }

  const anyLibrary = { root: 'libs/puni/shared/test-services', name: 'puni-shared-test-services' };
  const cliProject = { root: 'apps/puni/cli', name: 'puni-cli' };
  const cli = readJson('apps/puni/cli/project.json');
  const ownCommand = (path: string, target: string) =>
    field(readJson(path), 'targets', target, 'options', 'command');

  const pinned: readonly PinnedCommand[] = [
    {
      at: 'nx.json test',
      configured: field(nx, 'targetDefaults', 'test', 'options', 'command'),
      directory: '{projectRoot}',
      today: testDefault,
      project: anyLibrary,
    },
    {
      at: 'nx.json test-integration',
      configured: field(nx, 'targetDefaults', 'test-integration', 'options', 'command'),
      directory: '{projectRoot}',
      today: 'bun test .integration.test.ts --timeout=60000',
      project: anyLibrary,
    },
    {
      at: 'nx.json test-browser',
      configured: field(nx, 'targetDefaults', 'test-browser', 'options', 'command'),
      directory: '.',
      today: 'bun apps/puni/cli/src/entrypoint.ts dash ui test-browser {projectName}',
      project: { root: 'libs/puni/ui/kit', name: 'puni-ui-kit' },
    },
    {
      at: 'project.json test',
      configured: ownCommand('project.json', 'test'),
      directory: '.',
      today: "bun test tests --timeout=20000 --path-ignore-patterns='**/ui-workspace.test.ts'",
      project: { root: '.', name: 'workspace' },
    },
    {
      at: 'apps/puni/cli/project.json test',
      configured: field(cli, 'targets', 'test', 'options', 'command'),
      directory: '{projectRoot}',
      today: 'bun test src --timeout=20000 --parallel=2',
      project: cliProject,
    },
    {
      at: 'apps/puni/cli/project.json test smoke',
      configured: field(cli, 'targets', 'test', 'configurations', 'smoke', 'command'),
      directory: '{projectRoot}',
      today: 'bun test src --timeout=20000',
      project: cliProject,
    },
    ...[1, 2].map((part) => ({
      at: `apps/puni/cli/project.json test-${String(part)}`,
      configured: field(cli, 'targets', `test-${String(part)}`, 'options', 'command'),
      directory: '{projectRoot}',
      today: `bun test src --timeout=20000 --parallel=2 --shard=${String(part)}/2`,
      project: cliProject,
    })),
    ...[
      'libs/puni/user-platform/ports',
      'libs/puni/shared/ports',
      'libs/puni/shared/auth-client',
      'libs/puni/shared/converge',
    ].map((library) => ({
      at: `${library}/project.json test`,
      configured: ownCommand(`${library}/project.json`, 'test'),
      directory: '{projectRoot}',
      today: ownLibraryTest,
      project: { root: library, name: String(field(readJson(`${library}/project.json`), 'name')) },
    })),
  ];

  /** `text` with the project's root and name filled in, as Nx fills them in. */
  const fillIn = (text: string, { root: projectRoot, name }: PinnedCommand['project']) =>
    text.replaceAll('{projectRoot}', projectRoot).replaceAll('{projectName}', name);

  /** The words a shell makes of `line`, whose quoted words hold no space. */
  const shellWords = (line: string) =>
    line
      .split(' ')
      .filter((word) => word !== '')
      .map((word) => word.replaceAll("'", ''));

  interface PuniRecordedStart {
    readonly args: readonly string[];
    readonly cwd: string;
    readonly marker: string | null;
    readonly scope: string | null;
  }

  /**
   * A stub bun, to go first on PATH: it passes the workspace task to this Bun and records every
   * other start's argv, directory, marker and lease scope, then exits with `exitCode`.
   */
  function makeRecordingBun({ exitCode }: { readonly exitCode: number }) {
    const bin = scratchDirectories.createDirectory('puni-test-target-');
    const calls = join(bin, 'calls');
    writeFileSync(calls, '');
    writeBunStub(
      join(bin, 'bun'),
      `import { appendFileSync } from 'node:fs';
const args = Bun.argv.slice(2);
if (args[0] === 'scripts/workspace.ts') {
  const task = Bun.spawnSync([process.execPath, ...args], { stdio: ['inherit', 'inherit', 'inherit'] });
  process.exit(task.signalCode ? 1 : task.exitCode);
}
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({
  args, cwd: process.cwd(), marker: Bun.env.PUNI_TEST_SERVICES_TARGET ?? null,
  scope: Bun.env.PUNI_TEST_LEASE_SCOPE ?? null,
}) + '\\n');
process.exit(${String(exitCode)});`,
    );
    const readCalls = (): readonly PuniRecordedStart[] =>
      readFileSync(calls, 'utf8')
        .split('\n')
        .filter((recorded) => recorded !== '')
        .map((recorded) => JSON.parse(recorded) as PuniRecordedStart);
    return { path: `${bin}:${process.env['PATH'] ?? ''}`, readCalls };
  }

  /**
   * Runs `command`, filled in, with `extra` appended, through a shell from the workspace root as
   * Nx does, with a recording bun first on PATH. Answers each start's argv, directory and marker.
   */
  function runWithStubBun(
    pin: PinnedCommand,
    marker: string | undefined,
    extra: string,
  ): readonly unknown[] {
    const bun = makeRecordingBun({ exitCode: 0 });
    const line = `${fillIn(String(pin.configured), pin.project)}${extra === '' ? '' : ` ${extra}`}`;
    const child = Bun.spawnSync(['sh', '-c', line], {
      cwd: root,
      env: {
        ...process.env,
        PATH: bun.path,
        PUNI_TEST_SERVICES_TARGET: marker,
        // services run, or a gate under the marker, sets the fingerprint beside it.
        PUNI_TEST_SERVICES_FINGERPRINT: marker === undefined || marker === '' ? undefined : 'fp',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect([pin.at, child.exitCode, child.stderr.toString()]).toEqual([pin.at, 0, '']);
    return bun.readCalls().map(({ args, cwd, marker: seen }) => ({ args, cwd, marker: seen }));
  }

  /** The workspace root as a process started there names its directory. */
  const workspaceRoot = root.replace(/\/$/u, '');

  /**
   * Runs `bun scripts/workspace.ts gate parts...` from the workspace root as the outermost gate,
   * with `variables` over this process's PUNI_TEST_* variables, which it leaves out.
   */
  function runGate(
    parts: readonly string[],
    variables: Readonly<Record<string, string>>,
    path: string,
  ) {
    const outer = Object.entries(process.env).filter(
      ([name]) => !name.startsWith('PUNI_TEST_') && name !== 'PUNI_GATE_NESTED',
    );
    const child = Bun.spawnSync([process.execPath, 'scripts/workspace.ts', 'gate', ...parts], {
      cwd: root,
      env: { ...Object.fromEntries(outer), ...variables, PATH: path },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { exitCode: child.exitCode, stderr: child.stderr.toString() };
  }

  test('[p20] test-target starts the CLI by its decoded path from a checkout whose path holds a space', () => {
    const checkout = join(scratchDirectories.createDirectory('puni-test-target-'), 'a checkout');
    mkdirSync(join(checkout, 'scripts'), { recursive: true });
    // A copy, not a link, which Bun would run from its real place.
    for (const file of ['scripts/workspace.ts', 'scripts/tsconfig.json']) {
      copyFileSync(join(root, file), join(checkout, file));
    }
    // What the task's import of the test services library resolves through.
    symlinkSync(join(root, 'tsconfig.base.json'), join(checkout, 'tsconfig.base.json'));
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'));
    mkdirSync(join(checkout, 'libs/puni/shared'), { recursive: true });
    const library = 'libs/puni/shared/test-services';
    symlinkSync(join(root, library), join(checkout, library), 'dir');
    const bun = makeRecordingBun({ exitCode: 0 });
    const child = Bun.spawnSync(
      [process.execPath, 'scripts/workspace.ts', 'test-target', '.', 'bun', 'test', 'src'],
      {
        cwd: checkout,
        env: {
          ...process.env,
          PATH: bun.path,
          PUNI_TEST_SERVICES_TARGET: 'scratch',
          PUNI_TEST_SERVICES_FINGERPRINT: 'fp',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect([child.exitCode, child.stderr.toString()]).toEqual([0, '']);
    expect(bun.readCalls().map(({ args, cwd }) => ({ args, cwd }))).toEqual([
      {
        args: [
          join(checkout, 'apps/puni/cli/src/entrypoint.ts'),
          'dash',
          'ops',
          'services',
          'run',
          '--target',
          'scratch',
          '--',
          'bun',
          'test',
          'src',
        ],
        cwd: checkout,
      },
    ]);
  }, 30_000);

  test('[p20] a gate under the marker without its fingerprint first runs itself under services run', () => {
    const bun = makeRecordingBun({ exitCode: 7 });
    const parts = ['gate:checks', 'gate:lint:rest'];
    const gate = runGate(parts, { PUNI_TEST_SERVICES_TARGET: 'scratch' }, bun.path);
    // Its first and only start is services run, so no part starts Nx before the fingerprint is set.
    expect(bun.readCalls()).toEqual([
      {
        args: [
          entrypoint,
          'dash',
          'ops',
          'services',
          'run',
          '--target',
          'scratch',
          '--',
          'bun',
          'scripts/workspace.ts',
          'gate',
          ...parts,
        ],
        cwd: workspaceRoot,
        marker: 'scratch',
        scope: null,
      },
    ]);
    expect(gate.exitCode).toBe(7);
  }, 30_000);

  test('[p20] a gate under the marker runs its parts under the lease scope session', () => {
    const parts = ['gate:checks', 'gate:lint:rest'];
    const firstPart = (variables: Readonly<Record<string, string>>) => {
      const bun = makeRecordingBun({ exitCode: 3 });
      const gate = runGate(parts, variables, bun.path);
      expect(gate.exitCode).toBe(3);
      return bun.readCalls();
    };
    const fromServicesRun = {
      PUNI_TEST_SERVICES_TARGET: 'scratch',
      PUNI_TEST_SERVICES_FINGERPRINT: 'fp',
      PUNI_TEST_LEASE_SCOPE: 'command',
    };
    expect(firstPart(fromServicesRun)).toEqual([
      { args: ['run', 'gate:checks'], cwd: workspaceRoot, marker: 'scratch', scope: 'session' },
    ]);
    // With the marker unset the gate sets no scope.
    expect(firstPart({ PUNI_TEST_LEASE_SCOPE: 'command' })).toEqual([
      { args: ['run', 'gate:checks'], cwd: workspaceRoot, marker: null, scope: 'command' },
    ]);
  }, 30_000);

  /** Where the pinned command's task runs today's command. */
  const directoryOf = (pin: PinnedCommand) =>
    join(root, fillIn(pin.directory, pin.project)).replace(/\/$/u, '');

  /** Today's words after `bun`, filled in, then `extra`'s. */
  const todayArgs = (pin: PinnedCommand, extra: string) => [
    ...shellWords(fillIn(pin.today, pin.project)).slice(1),
    ...(appendedWords[extra] ?? []),
  ];

  test("[p10] each test command is the test-target task over its directory and today's command", () => {
    for (const pin of pinned) {
      expect([pin.at, pin.configured]).toEqual([
        pin.at,
        `${taskPrefix} ${pin.directory} ${pin.today}`,
      ]);
    }
  });

  test("[p10] with the marker unset each Nx test target runs today's command", () => {
    for (const pin of pinned) {
      expect([pin.at, runWithStubBun(pin, undefined, '')]).toEqual([
        pin.at,
        [{ args: todayArgs(pin, ''), cwd: directoryOf(pin), marker: null }],
      ]);
      // Empty is unset, and what Nx appends, as gate:smoke's --args, follows today's words.
      expect([pin.at, runWithStubBun(pin, '', appended)]).toEqual([
        pin.at,
        [{ args: todayArgs(pin, appended), cwd: directoryOf(pin), marker: '' }],
      ]);
    }
  }, 120_000);

  test('[p10] with the marker set each Nx test target runs through services run', () => {
    for (const pin of pinned) {
      for (const extra of ['', appended]) {
        expect([pin.at, extra, runWithStubBun(pin, 'scratch', extra)]).toEqual([
          pin.at,
          extra,
          [
            {
              args: [
                entrypoint,
                'dash',
                'ops',
                'services',
                'run',
                '--target',
                'scratch',
                '--',
                'bun',
                ...todayArgs(pin, extra),
              ],
              cwd: directoryOf(pin),
              marker: 'scratch',
            },
          ],
        ]);
      }
    }
  }, 120_000);

  test("[p10] the test target's cache inputs include the service-set fingerprint", () => {
    const fingerprint = { env: servicesRunVariables.fingerprint };
    expect(fingerprint).toEqual({ env: 'PUNI_TEST_SERVICES_FINGERPRINT' });
    const marker = { env: servicesRunVariables.target };
    expect(marker).toEqual({ env: 'PUNI_TEST_SERVICES_TARGET' });
    const inputs = ['default', '^production', fingerprint, marker];
    expect(field(nx, 'targetDefaults', 'test', 'cache')).toBe(true);
    expect(field(nx, 'targetDefaults', 'test', 'inputs')).toEqual(inputs);
    for (const shard of ['test-1', 'test-2']) {
      expect([shard, field(cli, 'targets', shard, 'inputs')]).toEqual([shard, inputs]);
    }
    for (const uncached of ['test-integration', 'test-browser']) {
      expect([uncached, field(nx, 'targetDefaults', uncached, 'cache')]).toEqual([uncached, false]);
    }
    // A project that declares its own inputs for a test target replaces the default's, so a
    // result cached without the marker or the services would be reused under them, skipping the
    // wrapper and its lease.
    const missing = listProjectFiles().flatMap((path) =>
      Object.entries(field(readJson(path), 'targets') ?? {}).flatMap(
        ([name, target]: [string, unknown]) => {
          const own = field(target, 'inputs');
          if (!testTargetName.test(name) || own === undefined) return [];
          return [fingerprint, marker].flatMap((input) =>
            Array.isArray(own) && own.some((entry) => Bun.deepEquals(entry, input))
              ? []
              : [`${path} ${name} lacks ${input.env}`],
          );
        },
      ),
    );
    expect(missing).toEqual([]);
  });

  /** The test targets whose command the marker must reach, by name. */
  const testTargetName = /^test(?:-integration|-browser|-\d+)?$/u;

  /** Each command `target` declares, where Nx reads one, named by where it is. */
  function listDeclaredCommands(
    path: string,
    name: string,
    target: unknown,
  ): readonly { readonly at: string; readonly command: unknown }[] {
    const own = [
      { at: `${path} ${name}`, command: field(target, 'command') },
      { at: `${path} ${name}`, command: field(target, 'options', 'command') },
      { at: `${path} ${name}`, command: field(target, 'options', 'commands') },
    ];
    const configured = Object.entries(field(target, 'configurations') ?? {}).flatMap(
      ([configuration, options]: [string, unknown]) => [
        { at: `${path} ${name} ${configuration}`, command: field(options, 'command') },
        { at: `${path} ${name} ${configuration}`, command: field(options, 'commands') },
      ],
    );
    return [...own, ...configured].filter(({ command }) => command !== undefined);
  }

  test('[p10] every project-specific test command has the marked form', () => {
    const declared = listProjectFiles().flatMap((path) =>
      Object.entries(field(readJson(path), 'targets') ?? {})
        .filter(([name]) => testTargetName.test(name))
        .flatMap(([name, target]: [string, unknown]) => listDeclaredCommands(path, name, target)),
    );
    const unmarked = declared.filter(
      ({ command }) =>
        typeof command !== 'string' ||
        !/^bun scripts\/workspace\.ts test-target (?:\{projectRoot\}|\.) \S/u.test(command),
    );
    expect(unmarked.map(({ at, command }) => `${at} runs ${JSON.stringify(command)}`)).toEqual([]);
    // Each is pinned above, so both of its forms are run.
    expect(declared.map(({ at }) => at).sort()).toEqual(
      pinned
        .map(({ at }) => at)
        .filter((at) => !at.startsWith('nx.json '))
        .sort(),
    );
  });

  interface ProjectFiles {
    readonly nx: unknown;
    readonly projects: readonly { readonly path: string; readonly json: unknown }[];
    /** Every file of the workspace by its path, and a reader of its text. */
    readonly files: readonly string[];
    readonly readText: (path: string) => string;
  }

  /** The words the test-target task of `command` runs: those after its directory. */
  function taskWordsOf(command: string): readonly string[] | undefined {
    const words = /^bun scripts\/workspace\.ts test-target \S+ (.+)$/u.exec(command)?.[1];
    return words === undefined ? undefined : shellWords(words);
  }

  /**
   * The projects among `workspace`'s whose sources read PUNI_TEST_POSTGRES_URL and whose `test`
   * command, its own or nx.json's, runs bun test with --parallel: its workers would share the one
   * lease the target holds and empty one another's schemas. A command not run by the test-target
   * task is named too, since its words under services run are not known.
   */
  function findParallelPostgresProjects(workspace: ProjectFiles): readonly string[] {
    const directories = workspace.projects.map(({ path }) => dirname(path));
    const ownerOf = (file: string) =>
      directories
        .filter((directory) => directory === '.' || file.startsWith(`${directory}/`))
        .sort((left, right) => right.length - left.length)[0];
    const readsPostgres = new Set(
      workspace.files
        .filter((file) => /\.tsx?$/u.test(file))
        .filter((file) => {
          const text = workspace.readText(file);
          return (
            text.includes(serviceVariables.postgres) || text.includes('serviceVariables.postgres')
          );
        })
        .map(ownerOf),
    );
    const fallback = field(workspace.nx, 'targetDefaults', 'test');
    return workspace.projects.flatMap(({ path, json }) => {
      if (!readsPostgres.has(dirname(path))) return [];
      const target = field(json, 'targets', 'test');
      if (target === undefined) return [];
      const declared = listDeclaredCommands(path, 'test', target);
      const commands =
        declared.length > 0
          ? declared
          : listDeclaredCommands(path, "test, by nx.json's default,", fallback);
      return commands.flatMap(({ at, command }) => {
        const words = typeof command === 'string' ? taskWordsOf(command) : undefined;
        if (words === undefined) {
          return [`${at}: ${JSON.stringify(command)} is not run by the test-target task`];
        }
        const isBunTest = words[0] === 'bun' && words[1] === 'test';
        return isBunTest && words.some((word) => /^--parallel(?:=|$)/u.test(word))
          ? [
              `${at}: ${dirname(path)} reads ${serviceVariables.postgres} and runs bun test with --parallel`,
            ]
          : [];
      });
    });
  }

  test('[p20] no Postgres-using project runs bun test with --parallel', () => {
    const wrapped = (words: string) => `${taskPrefix} {projectRoot} ${words}`;
    const reading = "const url = process.env['PUNI_TEST_POSTGRES_URL'];\n";
    const scratch: Readonly<Record<string, string>> = {
      'libs/a/src/a.test.ts': reading,
      'libs/b/src/b.test.ts': 'export {};\n',
      'libs/c/src/c.test.ts': reading,
      'libs/d/src/d.test.ts': 'const url = serviceVariables.postgres;\n',
    };
    const project = (test: unknown) => ({ targets: { test } });
    const scratchWorkspace: ProjectFiles = {
      nx: { targetDefaults: { test: { options: { command: wrapped('bun test src') } } } },
      projects: [
        {
          path: 'libs/a/project.json',
          json: project({ options: { command: wrapped('bun test src --parallel=2') } }),
        },
        {
          path: 'libs/b/project.json',
          json: project({ options: { command: wrapped('bun test src --parallel') } }),
        },
        { path: 'libs/c/project.json', json: project({}) },
        {
          path: 'libs/d/project.json',
          json: project({
            configurations: { smoke: { command: wrapped('bun test src --parallel') } },
          }),
        },
      ],
      files: Object.keys(scratch),
      readText: (path) => scratch[path] ?? '',
    };
    expect(findParallelPostgresProjects(scratchWorkspace)).toEqual([
      `libs/a/project.json test: libs/a reads ${serviceVariables.postgres} and runs bun test with --parallel`,
      `libs/d/project.json test smoke: libs/d reads ${serviceVariables.postgres} and runs bun test with --parallel`,
    ]);

    const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard'], { cwd: root });
    if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
    const thisWorkspace: ProjectFiles = {
      nx,
      projects: listProjectFiles().map((path) => ({ path, json: readJson(path) })),
      files: listed.stdout
        .toString()
        .split('\n')
        .filter((path) => path !== '' && existsSync(join(root, path))),
      readText: (path) => readFileSync(join(root, path), 'utf8'),
    };
    expect(findParallelPostgresProjects(thisWorkspace)).toEqual([]);
  });
});

/**
 * The infra-lint part lints infra/ansible with the linters of the Ansible controller image, which
 * every converge also runs: the same Python, the same hash-locked requirements and collections.
 */
describe('[p20] the infra lint part', () => {
  const steps = field(workflow, 'jobs', 'part', 'steps');
  const infraSteps = (Array.isArray(steps) ? steps : []).filter(
    (step: unknown) => field(step, 'if') === "matrix.part == 'infra-lint'",
  );

  test('runs bun run infra:lint, whole and affected', () => {
    expect(workflowText).toContain(
      '- part: infra-lint\n            budget: 92\n            whole: bun run infra:lint\n            affected: bun run infra:lint\n',
    );
    expect(workspaceArgs('infra:lint').at(-1)).toBe('infra-lint');
  });

  test("sets up the controller image's Python and installs its locked linters and collections", () => {
    const image = /^FROM docker\.io\/library\/python:(\d+\.\d+)-/mu.exec(
      readFileSync(join(root, 'infra/ansible/controller/Containerfile'), 'utf8'),
    )?.[1];
    expect(image).toBeDefined();
    expect(field(infraSteps[0], 'with', 'python-version')).toBe(image);
    expect(field(infraSteps[1], 'run')).toBe(
      'python -m pip install --require-hashes --requirement infra/ansible/controller/requirements.txt',
    );
    expect(field(infraSteps[2], 'run')).toBe(
      'ansible-galaxy collection install --no-cache --requirements-file infra/ansible/controller/collections.yml',
    );
    expect(infraSteps).toHaveLength(3);
  });

  test('without the linters on PATH it fails, naming them and how to install them', () => {
    const bin = scratchDirectories.createDirectory('puni-infra-lint-');
    const child = Bun.spawnSync(workspaceArgs('infra:lint'), {
      env: { PATH: bin },
      stderr: 'pipe',
    });
    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toBe(
      'error: infra:lint needs yamllint and ansible-lint on PATH: in a virtual environment, pip install --require-hashes -r infra/ansible/controller/requirements.txt, then ansible-galaxy collection install -r infra/ansible/controller/collections.yml\n',
    );
  });
});

/** Runs the gate's format task with a stub that accepts only the format check. */
function runFormatStep(exitCode: number) {
  const bin = scratchDirectories.createDirectory('puni-format-step-');
  writeBunStub(
    join(bin, 'bun'),
    `process.exitCode = Bun.argv.slice(2).join(' ') === 'fmt --check' ? ${String(exitCode)} : 2;`,
  );
  const child = Bun.spawnSync(workspaceArgs('gate:format'), {
    env: { PATH: `${bin}:/usr/bin:/bin` },
    stderr: 'pipe',
  });
  return { exitCode: child.exitCode, stderr: child.stderr.toString() };
}

/** Formatting is Bun's own `bun fmt`; Prettier is not a dependency. */
test('[p30] prettier is not a dependency', () => {
  const manifest = readJson('package.json');
  expect(field(manifest, 'devDependencies', 'prettier')).toBeUndefined();
  expect(field(manifest, 'dependencies', 'prettier')).toBeUndefined();
});

/** knip judges the whole repository in about a second, so the affected gate runs all of it too. */
test('[p20] the checks part, whole and affected, runs the dead-code gate', () => {
  for (const part of ['gate:checks', 'gate:checks:affected']) {
    expect(workspaceArgs(part)).toContain('gate:dead-code');
  }
  expect(workspaceArgs('gate:dead-code').at(-1)).toBe('dead-code');
});

/** knip.jsonc ignores lefthook as unused, so this test, not knip, keeps the hook's runner installed. */
test('[p20] lefthook, which runs the pre-commit hook, stays a devDependency', () => {
  expect(field(readJson('package.json'), 'devDependencies', 'lefthook')).toBeString();
});

/**
 * The pre-commit hook blocks only the one breach that cannot be undone once pushed: a staged
 * secret. The post-commit hook blocks nothing; it runs the commit checks CI runs on a pull
 * request on the commit just made, so its findings show where the commit was made. After a
 * checkout or merge, a hook keeps the records clone's own pre-commit hook installed, blocking nothing.
 */
test('[p10] the pre-commit hook runs only the staged secrets check; post-commit judges the commit', () => {
  const hooks = Bun.YAML.parse(readFileSync(join(root, 'lefthook.yml'), 'utf8'));
  expect(hooks).toEqual({
    'pre-commit': {
      commands: {
        secrets: { run: 'bun apps/puni/cli/src/entrypoint.ts burokrat check --staged' },
      },
    },
    'post-commit': {
      commands: { 'commit-checks': { run: 'bun scripts/workspace.ts last-commit' } },
    },
    'post-checkout': {
      commands: { 'records-hook': { run: 'bun scripts/workspace.ts records-hook-ensure' } },
    },
    'post-merge': {
      commands: { 'records-hook': { run: 'bun scripts/workspace.ts records-hook-ensure' } },
    },
  });
});

test('[p20] the post-commit check judges HEAD~1..HEAD and says to amend on a finding', () => {
  const dir = scratchDirectories.createDirectory('puni-last-commit-');
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', ...args], {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'a',
        GIT_AUTHOR_EMAIL: 'a@example.invalid',
        GIT_COMMITTER_NAME: 'a',
        GIT_COMMITTER_EMAIL: 'a@example.invalid',
      },
    });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const bin = scratchDirectories.createDirectory('puni-last-commit-bin-');
  writeBunStub(join(bin, 'bun'), "console.log(Bun.argv.slice(2).join(' ')); process.exit(1);");
  const only = Bun.spawnSync(['bun', join(root, 'scripts/workspace.ts'), 'last-commit'], {
    cwd: dir,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0' },
  });
  expect(only.exitCode).toBe(0);
  git('commit', '-q', '--allow-empty', '-m', 'two');
  const child = Bun.spawnSync(
    [process.execPath, join(root, 'scripts/workspace.ts'), 'last-commit'],
    {
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin` },
    },
  );
  expect(child.stdout.toString()).toContain('run puni burokrat check --commits HEAD~1..HEAD');
  expect(child.stderr.toString()).toContain('git commit --amend');
  expect(child.exitCode).toBe(1);
});

describe('[p10] gate:affected judges every commit of the pull request for secrets', () => {
  test('over NX_BASE..HEAD', () => {
    expect(workspaceArgs('gate:checks:affected')).toContain('gate:commits');
    const bin = scratchDirectories.createDirectory('puni-commits-step-');
    writeBunStub(join(bin, 'bun'), "console.log(Bun.argv.slice(2).join(' '));");
    const child = Bun.spawnSync(workspaceArgs('gate:commits'), {
      env: { PATH: bin, NX_BASE: 'origin/main' },
      stdout: 'pipe',
    });
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe('run puni burokrat check --commits origin/main..HEAD\n');
  });

  test('without NX_BASE it stops, naming NX_BASE, before running anything', () => {
    const bin = scratchDirectories.createDirectory('puni-commits-step-');
    writeBunStub(join(bin, 'bun'), "console.log('ran');");
    const child = Bun.spawnSync(workspaceArgs('gate:commits'), {
      env: { PATH: bin },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(child.exitCode).not.toBe(0);
    expect(child.stdout.toString()).toBe('');
    expect(child.stderr.toString()).toContain('NX_BASE: set NX_BASE to the base of the range');
  });
});

describe('[p10] the CI workflow judges every push for secrets', () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

  test('on pushes to every branch, and to every tag but those of builds', () => {
    expect(field(Bun.YAML.parse(workflow), 'on', 'push')).toEqual({
      branches: ['**'],
      tags: ['**', '!build/*'],
    });
  });

  test('in a job of its own, before and apart from the gate, skipping only a deleted ref', () => {
    expect(workflow).toContain(
      "  pushed-commits:\n    if: github.event_name == 'push' && !github.event.deleted\n",
    );
    expect(workflow.indexOf('  pushed-commits:')).toBeLessThan(workflow.indexOf('  gate:'));
  });

  test('over the pushed range, from main for a new ref, as merged history on main and tags', () => {
    const bin = scratchDirectories.createDirectory('puni-ci-commits-');
    for (const tool of ['bun', 'git']) {
      writeFileSync(
        join(bin, tool),
        `#!${process.execPath}\nconsole.log(JSON.stringify([${JSON.stringify(tool)}, ...Bun.argv.slice(2)]));\n`,
        { mode: 0o755 },
      );
    }
    for (const [ref, before, base, merged] of [
      ['refs/heads/topic', '0'.repeat(40), 'origin/main', []],
      ['refs/heads/main', 'base', 'base', ['--merged']],
      ['refs/tags/v1', 'base', 'base', ['--merged']],
    ] as const) {
      const child = Bun.spawnSync(
        [process.execPath, ...ciArgs('pushed-commits', 'secrets in the pushed commits')],
        {
          env: { PATH: bin, PUSHED_RANGE_BASE: before, PUSHED_RANGE_HEAD: 'head', GITHUB_REF: ref },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(child.stderr.toString()).toBe('');
      expect(child.exitCode).toBe(0);
      expect(
        child.stdout
          .toString()
          .trim()
          .split('\n')
          .map((line): unknown => JSON.parse(line)),
      ).toEqual([
        ['git', 'cat-file', '-e', `${base}^{commit}`],
        ['bun', 'run', 'puni', 'burokrat', 'check', '--commits', `${base}..head`, ...merged],
      ]);
    }
  });
});

/** Whether a push of `tag` starts `workflow`, as GitHub reads its filters: the last match decides. */
function startsOnTag(workflow: unknown, tag: string): boolean {
  const triggers = field(workflow, 'on');
  const named = typeof triggers === 'string' ? [triggers] : triggers;
  if (Array.isArray(named)) return named.includes('push') || named.includes('create');
  if (typeof named !== 'object' || named === null) throw new Error('the workflow has no triggers');
  if ('create' in named) return true;
  if (!('push' in named)) return false;
  const filters = field(named, 'push', 'tags');
  if (filters === undefined) return field(named, 'push', 'branches') === undefined;
  return readStrings(filters).reduce((starts, filter) => {
    const refuses = filter.startsWith('!');
    return new Bun.Glob(refuses ? filter.slice(1) : filter).match(tag) ? !refuses : starts;
  }, false);
}

test('[p20] a build tag starts no job', () => {
  const directory = join(root, '.github/workflows');
  const started = (tag: string) =>
    readdirSync(directory).filter((name) =>
      startsOnTag(Bun.YAML.parse(readFileSync(join(directory, name), 'utf8')), tag),
    );
  expect(started('build/2026.12.14-a05afce5')).toEqual([]);
  expect(started('v1')).toEqual(['ci.yml']);
});

test('[p10] pushed-commits after a force-push judges the branch from main when the old head is gone', () => {
  const bin = scratchDirectories.createDirectory('puni-ci-force-');
  const calls = join(bin, 'calls');
  writeFileSync(
    join(bin, 'git'),
    `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = Bun.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(['git', ...args]) + '\\n');
if (args[0] === 'merge-base') console.log('mergebase');
else if (args[2] === 'gone^{commit}' || args[0] === 'fetch') process.exitCode = 1;
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, 'bun'),
    `#!${process.execPath}
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(['bun', ...Bun.argv.slice(2)]) + '\\n');
`,
    { mode: 0o755 },
  );
  const child = Bun.spawnSync(
    [process.execPath, ...ciArgs('pushed-commits', 'secrets in the pushed commits')],
    {
      env: {
        PATH: bin,
        PUSHED_RANGE_BASE: 'gone',
        PUSHED_RANGE_HEAD: 'head',
        GITHUB_REF: 'refs/heads/topic',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expect(child.exitCode).toBe(0);
  expect(child.stderr.toString()).toContain('replaced by a force-push');
  const ran = readFileSync(calls, 'utf8')
    .trim()
    .split('\n')
    .map((line): unknown => JSON.parse(line));
  expect(ran).toContainEqual(['git', 'fetch', '--no-tags', 'origin', 'gone']);
  expect(ran.at(-1)).toEqual([
    'bun',
    'run',
    'puni',
    'burokrat',
    'check',
    '--commits',
    'mergebase..head',
  ]);
});

/**
 * Runs the `gate:lint:fast` script with `bun` a stub: one whose `bun lint --help`
 * describes the linter when `hasLint`, and whose `bun lint` run records its arguments and exits
 * `exitCode`.
 */
function runFastLint(hasLint: boolean, exitCode: number) {
  const bin = scratchDirectories.createDirectory('puni-fast-lint-');
  const calls = join(bin, 'calls');
  const help = hasLint
    ? "console.log('Find and fix problems in JavaScript and TypeScript.');"
    : 'process.exitCode = 1;';
  writeBunStub(
    join(bin, 'bun'),
    `import { appendFileSync } from 'node:fs';
if (Bun.argv[3] === '--help') { ${help} }
else {
  appendFileSync(${JSON.stringify(calls)}, Bun.argv.slice(2).join(' ') + '\\n');
  process.exitCode = ${String(exitCode)};
}`,
  );
  const child = Bun.spawnSync(workspaceArgs('gate:lint:fast'), {
    env: { PATH: `${bin}:/usr/bin:/bin` },
    stderr: 'pipe',
  });
  const ran = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return { exitCode: child.exitCode, stderr: child.stderr.toString(), ran };
}

/**
 * Before ESLint, the lint part runs Bun's own `bun lint` over the same `eslint.config.js`: it
 * finds most breaches in about a second. ESLint still judges every rule, so a Bun without
 * `bun lint`, or a rule `bun lint` cannot run, leaves the verdict to ESLint alone. ESLint runs
 * in parts that together are the whole repository, so each CI job stays short, under Nx so that
 * its module-boundary rule has the project graph: one process builds the shared type information once, where a run per project builds it
 * per project. Each project's own `lint` target stays, to re-run one project alone.
 */
describe('[p20] the fast lint step', () => {
  test('the lint part runs it, then ESLint over each large part and over all the rest, on any change', () => {
    const scripts = field(readJson('package.json'), 'scripts');
    expect(field(scripts, 'gate')).toContain(
      'gate:lint:rest gate:lint:shared gate:lint:burokrat gate:lint:user-platform',
    );
    expect(field(scripts, 'gate:lint:rest')).toBe(
      'bun scripts/workspace.ts gate gate:lint:fast gate:lint:eslint',
    );
    expect(field(scripts, 'gate:lint:eslint')).toBe('nx run workspace:lint-rest');
    for (const part of ['shared', 'burokrat', 'user-platform']) {
      expect(field(scripts, `gate:lint:${part}`)).toBe(`nx run workspace:lint-${part}`);
    }
    for (const [target, files] of [
      ['lint-shared', 'libs/puni/shared'],
      ['lint-burokrat', 'libs/puni/burokrat'],
      ['lint-user-platform', "'{apps,libs}/puni/user-platform/**'"],
      [
        'lint-rest',
        ". --ignore-pattern 'libs/puni/{shared,burokrat}/**' --ignore-pattern '{apps,libs}/puni/user-platform/**' --ignore-pattern '{apps,libs}/puni/ui/**'",
      ],
    ] as const) {
      expect(field(readJson('project.json'), 'targets', target)).toEqual({
        cache: true,
        executor: 'nx:run-commands',
        inputs: ['{workspaceRoot}/**/*'],
        options: { command: `NODE_OPTIONS=--max-old-space-size=8192 bunx eslint ${files}` },
      });
    }
  });

  test('the root package.json has no lint script, which bun lint would run in its place', () => {
    expect(field(readJson('package.json'), 'scripts', 'lint')).toBeUndefined();
  });

  test("a Bun with bun lint runs it type-aware, its exit code the step's", () => {
    for (const exitCode of [0, 1]) {
      expect(runFastLint(true, exitCode)).toEqual({
        exitCode,
        stderr: '',
        ran: 'lint --type-aware --allow-unsupported\n',
      });
    }
  });

  test('a Bun without bun lint says so and passes, leaving ESLint to judge', () => {
    expect(runFastLint(false, 1)).toEqual({
      exitCode: 0,
      stderr: 'gate:lint:fast: this Bun has no bun lint, so ESLint judges alone\n',
      ran: '',
    });
  });
});

/**
 * The tests of the command line run in parts, so that each CI job stays within its budget. Bun gives
 * each file to exactly one of the shards `1/n` to `n/n`.
 */
describe('[p20] the parts of the command line tests', () => {
  const parts = [1, 2] as const;
  const cli = field(readJson('apps/puni/cli/project.json'), 'targets');

  test('are all the shards of the whole, run as it is run', () => {
    const whole = field(cli, 'test', 'options', 'command');
    const defaults = field(nx, 'targetDefaults', 'test');
    expect(Object.keys(cli ?? {}).filter((name) => name.startsWith('test-'))).toEqual(
      parts.map((part) => `test-${String(part)}`),
    );
    for (const part of parts) {
      const shard = `--shard=${String(part)}/${String(parts.length)}`;
      expect(field(cli, `test-${String(part)}`)).toEqual({
        ...(defaults as object),
        dependsOn: field(cli, 'test', 'dependsOn'),
        options: {
          ...(field(defaults, 'options') as object),
          command: `${String(whole)} ${shard}`,
        },
      });
    }
  });

  test('are each run by both gate scripts and by a job of CI', () => {
    const scripts = field(readJson('package.json'), 'scripts');
    for (const part of parts) {
      const script = `gate:test:cli:${String(part)}`;
      expect(field(scripts, script)).toBe(`nx run puni-cli:test-${String(part)}`);
      expect(workspaceArgs('gate')).toContain(script);
      expect(workspaceArgs('gate:affected')).toContain(script);
      expect(workflowText).toContain(
        `- part: test-cli-${String(part)}\n            budget: 92\n            whole: bun run ${script}\n            affected: bun run ${script}\n`,
      );
    }
  });
});

/** The projects Nx shows when given `option`, as `--exclude=...` or `--projects=...`. */
function listShownProjects(option: string): string[] {
  const child = Bun.spawnSync(['bunx', 'nx', 'show', 'projects', '--json', option], {
    env: { ...process.env, NX_DAEMON: 'false' },
  });
  if (child.exitCode !== 0) {
    throw new Error(
      `nx show projects ${option} exited ${String(child.exitCode)}: ${child.stderr.toString()}`,
    );
  }
  return readStrings(JSON.parse(child.stdout.toString()));
}

/** The `--projects` option of the script that lints and tests the UI projects in the gate part ui. */
function uiProjectsOption(): string {
  const script = String(field(readJson('package.json'), 'scripts', 'gate:ui:projects'));
  const option = /^nx run-many -t lint test (--projects=\S+)$/u.exec(script)?.[1];
  if (option === undefined) throw new Error(`gate:ui:projects runs ${script}`);
  return option;
}

/**
 * The UI projects' lint and tests are the gate part ui, beside tests/ui-workspace.test.ts, so the
 * lint and test parts, near their budgets on a slow runner, leave them out. The fast lint step,
 * `bun lint` over the whole repository, still reads them.
 */
test("[p20] the UI projects' lint and tests run in the gate part ui and in no other part", () => {
  const scripts = field(readJson('package.json'), 'scripts');
  expect(field(scripts, 'gate:ui')).toBe(
    'bun scripts/workspace.ts gate gate:ui:projects gate:ui:workspace',
  );
  expect(field(scripts, 'gate:ui:projects')).toBe(
    'nx run-many -t lint test --projects=tag:scope:ui',
  );
  expect(field(scripts, 'gate:ui:workspace')).toBe(
    'bun test tests/ui-workspace.test.ts --timeout=20000',
  );
  expect(workspaceArgs('gate')).toContain('gate:ui');
  expect(workspaceArgs('gate:affected')).toContain('gate:ui');
  expect(workflowText).toContain(
    '- part: ui\n            budget: 92\n            whole: bun run gate:ui\n            affected: bun run gate:ui\n',
  );
  expect(field(readJson('project.json'), 'targets', 'test', 'options', 'command')).toContain(
    "--path-ignore-patterns='**/ui-workspace.test.ts'",
  );

  const ui = listShownProjects(uiProjectsOption());
  expect(ui).toContain('puni-ui-kit');
  const roots = ui.map((name) => {
    const path = listProjectFiles().find((file) => field(readJson(file), 'name') === name);
    return [name, dirname(path ?? '')] as const;
  });
  const ignored = /--ignore-pattern '\{apps,libs\}\/puni\/ui\/\*\*'/u;
  expect(
    String(field(readJson('project.json'), 'targets', 'lint-rest', 'options', 'command')),
  ).toMatch(ignored);
  expect(roots.filter(([, path]) => !/^(?:apps|libs)\/puni\/ui\//u.test(`${path}/`))).toEqual([]);
  expect(field(scripts, 'gate:lint:fast')).toBe('bun scripts/workspace.ts lint-fast');

  // A part and its affected form share an exclusion, so Nx is asked once for each.
  const exclusions = new Map<string, string[]>();
  for (const script of Object.keys(scripts ?? {}).filter((name) => name.startsWith('gate:test:'))) {
    const exclude = /--exclude='([^']+)'/u.exec(String(field(scripts, script)))?.[1];
    if (exclude !== undefined)
      exclusions.set(exclude, [...(exclusions.get(exclude) ?? []), script]);
  }
  for (const [exclude, users] of exclusions) {
    const tested = listShownProjects(`--exclude=${exclude}`).filter((name) => ui.includes(name));
    for (const script of users) expect([script, tested]).toEqual([script, []]);
  }
}, 120_000);

/** The other projects' tests run in four parts, so that each CI job stays within its budget. */
describe('[p20] the parts that run the tests of all projects but the CLI', () => {
  const parts = ['rest', 'shared', 'burokrat', 'user-platform'];
  const scripts = field(readJson('package.json'), 'scripts');

  function listTested(part: string): string[] {
    const exclude = /--exclude='([^']+)'/u.exec(String(field(scripts, `gate:test:${part}`)))?.[1];
    return listShownProjects(`--exclude=${String(exclude)}`);
  }

  test('test each of them once', () => {
    const names = listProjectFiles().map((path) => String(field(readJson(path), 'name')));
    // The gate part ui tests the UI projects, beside the cases of tests/ui-workspace.test.ts.
    const ui = listShownProjects(uiProjectsOption());
    expect(ui).not.toEqual([]);
    expect([...parts.flatMap(listTested), ...ui].toSorted()).toEqual(
      names.filter((name) => name !== 'puni-cli').toSorted(),
    );
  });

  test('are each run by both gate scripts and by a job of CI', () => {
    for (const part of parts) {
      const script = `gate:test:${part}`;
      const whole = String(field(scripts, script));
      expect(whole).toStartWith('nx run-many -t test --exclude=');
      expect(field(scripts, `${script}:affected`)).toBe(whole.replace('run-many', 'affected'));
      expect(workspaceArgs('gate')).toContain(script);
      expect(workspaceArgs('gate:affected')).toContain(`${script}:affected`);
      const job = part === 'rest' ? 'test' : `test-${part}`;
      expect(workflowText).toContain(
        `- part: ${job}\n            budget: ${String(part === 'rest' ? 125 : 92)}\n            whole: bun run ${script}\n            affected: bun run ${script}:affected\n`,
      );
    }
  });
});

/** Typecheck and build are a gate part of their own, apart from the checks, in both gate scripts and in CI. */
test('[p20] typecheck and build run as the build part, whole and affected', () => {
  const scripts = field(readJson('package.json'), 'scripts');
  expect(field(scripts, 'gate:build')).toBe('nx run-many -t typecheck build');
  expect(field(scripts, 'gate:build:affected')).toBe('nx affected -t typecheck build');
  expect(field(scripts, 'gate')).toContain('gate:checks gate:build ');
  expect(field(scripts, 'gate:affected')).toContain('gate:checks:affected gate:build:affected ');
  expect(workflowText).toContain(
    '- part: build\n            budget: 92\n            whole: bun run gate:build\n            affected: bun run gate:build:affected\n',
  );
});

describe('[p30] the gate format step', () => {
  test('prints the remedy when bun fmt --check fails', () => {
    expect(runFormatStep(1)).toEqual({
      exitCode: 1,
      stderr: 'fix: run bun run fix\n',
    });
  });

  test('passes quietly when bun fmt --check passes', () => {
    expect(runFormatStep(0)).toEqual({ exitCode: 0, stderr: '' });
  });
});

/**
 * Every `typecheck` target runs `bunx tsc`, which is TypeScript 7, the native compiler, installed
 * as `@typescript/native`. The `typescript` package stays on TypeScript 6 (`tsc6`) because
 * typescript-eslint and Nx's import analysis load the JavaScript compiler API, which TypeScript 7
 * does not ship. Were the `tsc` binary to come from the `typescript` package again, every
 * typecheck would silently run TypeScript 6.
 */
describe('[p20] typecheck targets', () => {
  test('the target default runs bunx tsc on the project', () => {
    expect(field(nx, 'targetDefaults', 'typecheck', 'options', 'command')).toBe(
      'bunx tsc --noEmit -p {projectRoot}/tsconfig.json',
    );
  });

  test('bunx tsc is TypeScript 7', () => {
    const child = Bun.spawnSync(['bunx', 'tsc', '--version'], { cwd: root });
    if (child.exitCode !== 0) throw new Error(`bunx tsc failed: ${child.stderr.toString()}`);
    expect(child.stdout.toString()).toMatch(/^Version 7\./u);
  });
});
