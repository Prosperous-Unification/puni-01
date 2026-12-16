import { beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { removeScratchDirectoriesAfterAll, runGit } from '@puni-monorepo/shared-testing';

const root = new URL('../', import.meta.url).pathname;
const scratchDirectories = removeScratchDirectoriesAfterAll();

/** A test file that records that it ran and on which dialect, and fails when `fails` holds there. */
function recordingTest(log: string, name: string, fails = 'false'): string {
  return `import { expect, test } from 'bun:test';
import { appendFileSync } from 'node:fs';
test('${name}', () => {
  const dialect = process.env['PUNI_TEST_DIALECT'];
  appendFileSync(${JSON.stringify(log)}, '${name} ' + dialect + '\\n');
  expect(${fails}).toBe(false);
});
`;
}

/**
 * An Nx workspace under this repository's own `nx.json` with the projects `files` writes. It holds
 * what the `test-browser` default's puni command needs: puni.json, the CLI linked in where the
 * command names it, and a Git repository, whose files the command lists.
 */
function createWorkspace(files: (log: string) => Readonly<Record<string, string>>) {
  const directory = scratchDirectories.createDirectory('puni-gate-integration-');
  const log = join(directory, 'ran');
  for (const shared of ['nx.json', 'package.json', 'puni.json']) {
    copyFileSync(join(root, shared), join(directory, shared));
  }
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'));
  mkdirSync(join(directory, 'apps/puni'), { recursive: true });
  symlinkSync(join(root, 'apps/puni/cli'), join(directory, 'apps/puni/cli'), 'dir');
  for (const [path, text] of Object.entries(files(log))) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  }
  runGit(directory, ['init', '-q']);
  return { directory, log };
}

function runIn(
  { directory, log }: { readonly directory: string; readonly log: string },
  args: readonly string[],
) {
  const outer = Object.entries(process.env).filter(
    ([name]) => !name.startsWith('NX_') && !name.startsWith('PUNI_TEST_'),
  );
  writeFileSync(log, '');
  const child = Bun.spawnSync([process.execPath, ...args], {
    cwd: directory,
    env: {
      ...Object.fromEntries(outer),
      NX_DAEMON: 'false',
      NX_NO_CLOUD: 'true',
      FORCE_COLOR: '0',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    ran: readFileSync(log, 'utf8').split('\n').filter(Boolean).sort(),
  };
}

function runGate(workspace: ReturnType<typeof createWorkspace>, ...dialects: readonly string[]) {
  const script = (
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts['gate:integration'];
  if (script !== 'bun scripts/workspace.ts gate:integration') {
    throw new Error(`gate:integration runs ${String(script)}`);
  }
  return runIn(workspace, [join(root, 'scripts/workspace.ts'), 'gate:integration', ...dialects]);
}

const project = (name: string, targets: readonly string[]) =>
  JSON.stringify({ name, targets: Object.fromEntries(targets.map((target) => [target, {}])) });

describe('[p10] gate:integration', () => {
  let passing: ReturnType<typeof createWorkspace>;
  beforeAll(() => {
    passing = createWorkspace((log) => ({
      'libs/store/project.json': project('store', ['test', 'test-integration']),
      'libs/store/src/unit.test.ts': recordingTest(log, 'store-unit'),
      'libs/store/src/rows/sign-in.integration.test.ts': recordingTest(log, 'store-integration'),
      'apps/fe/project.json': project('fe', ['test', 'test-integration', 'test-browser']),
      'apps/fe/src/unit.test.ts': recordingTest(log, 'fe-unit'),
      'apps/fe/src/client.integration.test.ts': recordingTest(log, 'fe-integration'),
      'apps/fe/src/shell.browser.test.ts': recordingTest(log, 'fe-browser'),
    }));
  });

  test('runs every test-integration and test-browser target once for each dialect', () => {
    const gate = runGate(passing);
    expect(gate.ran).toEqual([
      'fe-browser postgres',
      'fe-browser sqlite',
      'fe-integration postgres',
      'fe-integration sqlite',
      'store-integration postgres',
      'store-integration sqlite',
    ]);
    expect(gate.exitCode).toBe(0);
  }, 60_000);

  test('runs only the dialect named, as each job of the CI matrix does', () => {
    const gate = runGate(passing, 'sqlite');
    expect(gate.ran).toEqual([
      'fe-browser sqlite',
      'fe-integration sqlite',
      'store-integration sqlite',
    ]);
    expect(gate.exitCode).toBe(0);
  }, 60_000);

  test('refuses a dialect there is none of, naming those there are, before it runs anything', () => {
    expect(runGate(passing, 'mysql')).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'error: gate:integration: no dialect mysql; name sqlite or postgres, or none to run both\n',
      ran: [],
    });
  });

  test("a project's test target leaves its integration and browser tests out", () => {
    const nx = ['x', '--no-install', 'nx'];
    const unit = runIn(passing, [...nx, 'run-many', '-t', 'test', '--skip-nx-cache']);
    expect(unit.ran).toEqual(['fe-unit undefined', 'store-unit undefined']);
    expect(unit.exitCode).toBe(0);
  }, 60_000);

  test('a failing target fails it by name and dialect, after every other target ran', () => {
    const onPostgres = "dialect === 'postgres'";
    const gate = runGate(
      createWorkspace((log) => ({
        'libs/a/project.json': project('a', ['test-integration']),
        'libs/a/src/a.integration.test.ts': recordingTest(log, 'a', onPostgres),
        'libs/b/project.json': project('b', ['test-browser']),
        'libs/b/src/b.browser.test.ts': recordingTest(log, 'b'),
      })),
    );
    expect(gate.exitCode).toBe(1);
    expect(gate.ran).toEqual(['a postgres', 'a sqlite', 'b postgres', 'b sqlite']);
    expect(gate.stderr).toMatch(
      /Failed tasks:\s+- a:test-integration\s+gate:integration: failed on postgres; re-run/u,
    );
    expect(gate.stderr).not.toContain('failed on sqlite');
  }, 60_000);

  test('a project that declares a target and has no test for it fails', () => {
    const gate = runGate(
      createWorkspace(() => ({
        'libs/empty/project.json': project('empty', ['test-browser']),
        'libs/empty/src/unit.test.ts': '',
      })),
      'sqlite',
    );
    expect(gate.exitCode).toBe(1);
    expect(gate.stderr).toMatch(/Failed tasks:\s+- empty:test-browser\s/u);
  }, 60_000);

  test('passes, saying nothing ran, where no project declares either target', () => {
    const gate = runGate(
      createWorkspace(() => ({ 'libs/plain/project.json': project('plain', ['test']) })),
      'sqlite',
    );
    expect(gate.exitCode).toBe(0);
    expect(gate.stdout).toContain('No tasks were run');
  }, 60_000);
});
