import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/**
 * Runs the time-budget step of the gate part `part` `elapsed` seconds after its clock started, with `date`
 * a stub, through `sh` as GitHub runs a step.
 */
function runTimeBudget(part: string, elapsed: number) {
  const parts = field(workflow, 'jobs', 'part', 'strategy', 'matrix', 'include');
  if (!Array.isArray(parts)) throw new Error('the CI job part has no matrix');
  const budget = field(
    parts.find((entry: unknown) => field(entry, 'part') === part),
    'budget',
  );
  if (typeof budget !== 'number') throw new Error(`the gate part ${part} has no budget`);
  const bin = scratchDirectories.createDirectory('puni-time-budget-');
  writeFileSync(join(bin, 'date'), `#!/bin/sh\necho ${String(1000 + elapsed)}\n`, { mode: 0o755 });
  const child = Bun.spawnSync(['sh', '-e', '-c', readStepScript('part', 'time budget')], {
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      GATE_STARTED: '1000',
      GATE_MINUTES: String(field(workflow, 'jobs', 'part', 'env', 'GATE_MINUTES')),
      GATE_BUDGET: String(budget),
      GATE_PART: part,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

describe('[p10] the CI workflow', () => {
  test('runs for pushes to main, pull requests and the merge queue', () => {
    const triggers = /^on:\n((?: {2}.*\n)+)/mu.exec(workflowText)?.[1] ?? '';
    expect(triggers.match(/^ {2}[a-z_]+:/gmu)).toEqual([
      '  push:',
      '  pull_request:',
      '  merge_group:',
    ]);
  });

  test('a gate part within its budget passes; one past it fails, naming the part', () => {
    expect(field(workflow, 'jobs', 'part', 'env', 'GATE_MINUTES')).toBe(2);
    expect(field(workflow, 'jobs', 'part', 'env', 'GATE_BUDGET')).toBe('${{ matrix.budget }}');
    for (const [part, budget] of [
      ['checks', 72],
      ['build', 72],
      ['lint', 90],
      ['lint-shared', 90],
      ['test', 72],
      ['test-cli-1', 72],
      ['test-cli-2', 72],
      ['infra-lint', 72],
      ['postgres', 72],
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
    expect(field(workflow, 'jobs', 'gate', 'needs')).toBe('part');
    expect(field(workflow, 'jobs', 'gate', 'if')).toBe(
      "always() && (github.event_name != 'push' || github.ref == 'refs/heads/main')",
    );
    const steps = field(workflow, 'jobs', 'gate', 'steps');
    const script = field(Array.isArray(steps) ? steps[0] : undefined, 'run');
    if (typeof script !== 'string') throw new Error('the CI job gate runs no script');
    for (const [ending, exitCode] of [
      ['success', 0],
      ['failure', 1],
      ['cancelled', 1],
      ['skipped', 1],
    ] as const) {
      const child = Bun.spawnSync(['sh', '-e', '-c', script], {
        env: { PATH: '/usr/bin:/bin', PARTS: ending },
        stderr: 'pipe',
      });
      expect([ending, child.exitCode]).toEqual([ending, exitCode]);
    }
  });
});

describe('[p30] versions', () => {
  test('bun-types, a dependency for the globals doc comments link, is the Bun of .bun-version', () => {
    const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim();
    expect(field(readJson('package.json'), 'dependencies', 'bun-types')).toBe(pinned);
  });
});

/**
 * Runs the root package script `name` through `sh` in a scratch directory holding `.bun-version`
 * as `pin` (none when undefined), with `bun` a stub whose `bun --revision` prints `revision` and
 * whose other calls are recorded and pass.
 */
function runBunScript(name: string, pin: string | undefined, revision: string) {
  const directory = scratchDirectories.createDirectory('puni-bun-version-');
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  const calls = join(directory, 'calls');
  if (pin !== undefined) writeFileSync(join(directory, '.bun-version'), `${pin}\n`);
  writeFileSync(
    join(bin, 'bun'),
    `#!/bin/sh\nif [ "$1" = --revision ]; then echo '${revision}'; exit 0; fi\necho "$@" >> ${calls}\n`,
    { mode: 0o755 },
  );
  const script = field(readJson('package.json'), 'scripts', name);
  if (typeof script !== 'string') throw new Error(`package.json has no script ${name}`);
  const child = Bun.spawnSync(['sh', '-c', script], {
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
  test('both checks scripts run it first, silently but for what it says', () => {
    for (const name of ['gate:checks', 'gate:checks:affected']) {
      expect(field(readJson('package.json'), 'scripts', name)).toStartWith(
        'bun run --silent bun:check && ',
      );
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
      stdout: 'bun:pin: .bun-version and bun-types are now Bun 1.4.6\n',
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
 * The postgres part runs the run stores contract, the round journal's with it, against a
 * PostgreSQL service no other part starts, pinned by digest as the actions are.
 */
describe('[p20] the postgres part', () => {
  const parts = field(workflow, 'jobs', 'part', 'strategy', 'matrix', 'include');
  const named = (Array.isArray(parts) ? parts : []).filter(
    (entry: unknown) => field(entry, 'postgres') !== undefined,
  );

  test('alone names a postgres:17-alpine image pinned by digest, which the service starts', () => {
    expect(named.map((entry: unknown) => field(entry, 'part'))).toEqual(['postgres']);
    expect(field(named[0], 'postgres')).toMatch(/^postgres:17-alpine@sha256:[0-9a-f]{64}$/u);
    expect(field(workflow, 'jobs', 'part', 'services', 'postgres', 'image')).toBe(
      "${{ matrix.postgres || '' }}",
    );
  });

  test('runs the contract, whole and affected, with PUNI_TEST_POSTGRES_URL naming the service', () => {
    expect([field(named[0], 'whole'), field(named[0], 'affected')]).toEqual([
      'bun run gate:test:postgres',
      'bun run gate:test:postgres',
    ]);
    expect(field(readJson('package.json'), 'scripts', 'gate:test:postgres')).toEndWith(
      'bun test --timeout=20000 libs/puni/shared/testing/src/run-stores-contract.test.ts',
    );
    expect(readStepScript('part', 'the PostgreSQL service')).toContain(
      'PUNI_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres',
    );
  });

  test('without PUNI_TEST_POSTGRES_URL it fails, naming it', () => {
    const script = field(readJson('package.json'), 'scripts', 'gate:test:postgres');
    if (typeof script !== 'string')
      throw new Error('package.json has no script gate:test:postgres');
    const child = Bun.spawnSync(['/bin/sh', '-c', script], {
      env: { PATH: '/usr/bin:/bin' },
      stderr: 'pipe',
    });
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain(
      'PUNI_TEST_POSTGRES_URL: set PUNI_TEST_POSTGRES_URL to a PostgreSQL database the run stores contract may empty',
    );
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
      '- part: infra-lint\n            budget: 72\n            whole: bun run infra:lint\n            affected: bun run infra:lint\n',
    );
    expect(field(readJson('package.json'), 'scripts', 'infra:lint')).toEndWith(
      'cd infra/ansible && yamllint --strict . && ansible-lint',
    );
  });

  test("sets up the controller image's Python and installs its locked linters and collections", () => {
    const image = /^FROM docker\.io\/library\/python:(\d+\.\d+)-/mu.exec(
      readFileSync(join(root, 'infra/ansible/controller/Containerfile'), 'utf8'),
    )?.[1];
    expect(image).toBeDefined();
    expect(field(infraSteps[0], 'with', 'python-version')).toBe(image);
    expect(field(infraSteps[1], 'run')).toBe(
      'python -m pip install --require-hashes --requirement infra/ansible/controller/requirements.txt\nansible-galaxy collection install --no-cache --requirements-file infra/ansible/controller/collections.yml\n',
    );
    expect(infraSteps).toHaveLength(2);
  });

  test('without the linters on PATH it fails, naming them and how to install them', () => {
    const script = field(readJson('package.json'), 'scripts', 'infra:lint');
    if (typeof script !== 'string') throw new Error('package.json has no script infra:lint');
    const bin = scratchDirectories.createDirectory('puni-infra-lint-');
    const child = Bun.spawnSync(['/bin/sh', '-c', script], {
      env: { PATH: bin },
      stderr: 'pipe',
    });
    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toBe(
      'error: infra:lint needs yamllint and ansible-lint on PATH: pip install --require-hashes -r infra/ansible/controller/requirements.txt\n',
    );
  });
});

/** The scripts of the root `package.json` that run the gate's `bun fmt --check`. */
const gateScripts = ['gate:checks', 'gate:checks:affected'];

/** The `&&`-joined step of the `name` script that runs `bun fmt --check`. */
function readFormatStep(name: string): string {
  const script = field(readJson('package.json'), 'scripts', name);
  if (typeof script !== 'string') throw new Error(`package.json has no script ${name}`);
  const step = script.split(' && ').find((part) => part.includes('bun fmt --check'));
  if (step === undefined) throw new Error(`the ${name} script runs no bun fmt --check`);
  return step;
}

/**
 * Runs `step` with `bun` replaced by a stub exiting `exitCode`, through the shell `bun run` uses
 * for a package script.
 */
function runFormatStep(step: string, exitCode: number) {
  const bin = scratchDirectories.createDirectory('puni-format-step-');
  writeFileSync(join(bin, 'bun'), `#!/bin/sh\nexit ${String(exitCode)}\n`, { mode: 0o755 });
  const child = Bun.spawnSync(['sh', '-c', step], {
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
  const scripts = field(readJson('package.json'), 'scripts');
  for (const part of ['gate:checks', 'gate:checks:affected']) {
    const steps = String(field(scripts, part)).split(' && ');
    expect([part, steps.includes('bun run gate:dead-code')]).toEqual([part, true]);
  }
  expect(field(scripts, 'gate:dead-code')).toStartWith('knip ');
});

/** knip.jsonc ignores lefthook as unused, so this test, not knip, keeps the hook's runner installed. */
test('[p20] lefthook, which runs the pre-commit hook, stays a devDependency', () => {
  expect(field(readJson('package.json'), 'devDependencies', 'lefthook')).toBeString();
});

/**
 * The pre-commit hook runs only the one check whose breach cannot be undone once pushed: the
 * staged secrets check. CI judges everything else, the commits of a pull request included.
 */
test('[p10] the pre-commit hook runs only the staged secrets check', () => {
  const hooks = Bun.YAML.parse(readFileSync(join(root, 'lefthook.yml'), 'utf8'));
  expect(hooks).toEqual({
    'pre-commit': {
      commands: {
        secrets: { run: 'bun apps/puni/cli/src/entrypoint.ts burokrat check --staged' },
      },
    },
  });
});

/** The `&&`-joined step of the `gate:checks:affected` script that judges the pull request's commits. */
function readCommitsStep(): string {
  const script = field(readJson('package.json'), 'scripts', 'gate:checks:affected');
  if (typeof script !== 'string')
    throw new Error('package.json has no script gate:checks:affected');
  const step = script.split(' && ').find((part) => part.includes('--commits'));
  if (step === undefined) throw new Error('gate:checks:affected judges no commits');
  return step;
}

describe('[p10] gate:affected judges every commit of the pull request for secrets', () => {
  test('over NX_BASE..HEAD', () => {
    expect(readCommitsStep()).toBe(
      'bun run puni burokrat check --commits "${NX_BASE:?set NX_BASE to the base of the range, as NX_BASE=origin/main}..HEAD"',
    );
  });

  test('without NX_BASE it stops, naming NX_BASE, before running anything', () => {
    const bin = scratchDirectories.createDirectory('puni-commits-step-');
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\necho ran\n', { mode: 0o755 });
    const child = Bun.spawnSync(['sh', '-c', readCommitsStep()], {
      env: { PATH: `${bin}:/usr/bin:/bin` },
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

  test('on pushes to every branch and tag', () => {
    expect(workflow).toContain("  push:\n    branches: ['**']\n    tags: ['**']\n");
  });

  test('in a job of its own, before and apart from the gate, skipping only a deleted ref', () => {
    expect(workflow).toContain(
      "  pushed-commits:\n    if: github.event_name == 'push' && !github.event.deleted\n",
    );
    expect(workflow.indexOf('  pushed-commits:')).toBeLessThan(workflow.indexOf('  gate:'));
  });

  test('over the pushed range, from main for a new ref, as merged history on main and tags', () => {
    for (const line of [
      'if [ "$base" = 0000000000000000000000000000000000000000 ]; then base=origin/main; fi',
      'git cat-file -e "$base^{commit}"',
      'case "$GITHUB_REF" in refs/heads/main | refs/tags/*) merged=--merged ;; esac',
      'bun run puni burokrat check --commits "$base..$PUSHED_RANGE_HEAD" $merged',
      'bun run puni burokrat check --commits "$MERGE_GROUP_BASE..HEAD"',
    ]) {
      expect([line, workflow.includes(line)]).toEqual([line, true]);
    }
  });
});

/**
 * Runs the `gate:lint:fast` script through `sh` with `bun` a stub: one whose `bun lint --help`
 * describes the linter when `hasLint`, and whose `bun lint` run records its arguments and exits
 * `exitCode`.
 */
function runFastLint(hasLint: boolean, exitCode: number) {
  const bin = scratchDirectories.createDirectory('puni-fast-lint-');
  const calls = join(bin, 'calls');
  const help = hasLint
    ? "echo '  Find and fix problems in JavaScript and TypeScript.'; exit 0"
    : 'exit 1';
  writeFileSync(
    join(bin, 'bun'),
    `#!/bin/sh\nif [ "$2" = --help ]; then ${help}; fi\necho "$@" >> ${calls}\nexit ${String(exitCode)}\n`,
    { mode: 0o755 },
  );
  const script = field(readJson('package.json'), 'scripts', 'gate:lint:fast');
  if (typeof script !== 'string') throw new Error('package.json has no script gate:lint:fast');
  const child = Bun.spawnSync(['sh', '-c', script], {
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
 * in two parts that together are the whole repository, so each CI job stays short, under Nx so that its module-boundary rule has the project
 * graph: one process builds the shared type information once, where a run per project builds it
 * per project. Each project's own `lint` target stays, to re-run one project alone.
 */
describe('[p20] the fast lint step', () => {
  test('the lint part runs it, then ESLint over the shared libraries and over all the rest, on any change', () => {
    const scripts = field(readJson('package.json'), 'scripts');
    expect(field(scripts, 'gate')).toContain('bun run gate:lint:rest && bun run gate:lint:shared');
    expect(field(scripts, 'gate:lint:rest')).toBe(
      'bun run gate:lint:fast && nx run workspace:lint-rest',
    );
    expect(field(scripts, 'gate:lint:shared')).toBe('nx run workspace:lint-shared');
    for (const [target, files] of [
      ['lint-shared', 'libs/puni/shared'],
      ['lint-rest', ". --ignore-pattern 'libs/puni/shared/**'"],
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
      expect(field(scripts, 'gate')).toContain(`bun run ${script}`);
      expect(field(scripts, 'gate:affected')).toContain(`bun run ${script}`);
      expect(workflowText).toContain(
        `- part: test-cli-${String(part)}\n            budget: 72\n            whole: bun run ${script}\n            affected: bun run ${script}\n`,
      );
    }
  });
});

/** Typecheck and build are a gate part of their own, apart from the checks, in both gate scripts and in CI. */
test('[p20] typecheck and build run as the build part, whole and affected', () => {
  const scripts = field(readJson('package.json'), 'scripts');
  expect(field(scripts, 'gate:build')).toBe('nx run-many -t typecheck build');
  expect(field(scripts, 'gate:build:affected')).toBe('nx affected -t typecheck build');
  expect(field(scripts, 'gate')).toContain('bun run gate:checks && bun run gate:build && ');
  expect(field(scripts, 'gate:affected')).toContain(
    'bun run gate:checks:affected && bun run gate:build:affected && ',
  );
  expect(workflowText).toContain(
    '- part: build\n            budget: 72\n            whole: bun run gate:build\n            affected: bun run gate:build:affected\n',
  );
});

describe('[p30] the gate format step', () => {
  test.each(gateScripts)('%s prints the remedy when bun fmt --check fails', (name) => {
    expect(runFormatStep(readFormatStep(name), 1)).toEqual({
      exitCode: 1,
      stderr: 'fix: run bun run fix\n',
    });
  });

  test.each(gateScripts)('%s passes quietly when bun fmt --check passes', (name) => {
    expect(runFormatStep(readFormatStep(name), 0)).toEqual({ exitCode: 0, stderr: '' });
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
