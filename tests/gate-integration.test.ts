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
test(${JSON.stringify(name)}, () => {
  const dialect = process.env['PUNI_TEST_DIALECT'];
  appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + ' ' + dialect + '\\n');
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
  const directory = scratchDirectories.createDirectory('gate-');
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
  env: Readonly<Record<string, string>> = {},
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
      ...env,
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

const authProject = 'puni-user-platform-auth';
const authDirectory = 'apps/puni/user-platform/auth';
const hostedCommand = [join(root, 'scripts/ci.ts'), 'integration-partition'];
const authPartitions = ['auth-1', 'auth-2'] as const;

describe('[p10] hosted integration partitions', () => {
  test('Native auth shards cover the unsharded path filter', () => {
    const workspace = createWorkspace((log) => {
      const files: Record<string, string> = {};
      // Preserve the project-relative source tree. Bun decides which paths are test files.
      const sources = new Bun.Glob('**/*.{js,jsx,ts,tsx,mts,cts,mjs,cjs}');
      for (const path of sources.scanSync({ cwd: join(root, authDirectory), dot: true })) {
        files[join(authDirectory, path)] = recordingTest(log, path);
      }
      files[join(authDirectory, 'project.json')] = readFileSync(
        join(root, authDirectory, 'project.json'),
        'utf8',
      );
      return files;
    });
    const cwd = join(workspace.directory, authDirectory);
    const bin = join(workspace.directory, 'bin');
    mkdirSync(bin);
    const invocation = join(workspace.directory, 'invocation.json');
    // Capture the final argv at the executable boundary, then run that very command with pinned Bun.
    writeFileSync(
      join(bin, 'bun'),
      `#!${process.execPath}
import { writeFileSync } from 'node:fs';
const args = Bun.argv.slice(2);
writeFileSync(${JSON.stringify(invocation)}, JSON.stringify({
  args, cwd: process.cwd(), dialect: Bun.env.PUNI_TEST_DIALECT, agent: Bun.env.AGENT,
  claude: Bun.env.CLAUDECODE, version: Bun.version,
}));
const child = Bun.spawnSync([process.execPath, ...args], { stdout: 'inherit', stderr: 'inherit' });
process.exit(child.signalCode ? 1 : child.exitCode);
`,
      { mode: 0o755 },
    );
    const nested = 'src/new/nested/extra.integration.test.ts';
    const control = 'src/new/nested/control.test.ts';
    function recordedPaths(dialect: string) {
      const whole = runIn(
        { ...workspace, directory: cwd },
        ['test', '.integration.test.ts', '--timeout=60000'],
        {
          PUNI_TEST_DIALECT: dialect,
        },
      );
      expect(whole.exitCode, whole.stderr).toBe(0);
      const sharded = authPartitions.flatMap((partition, index) => {
        const shard = `${String(index + 1)}/2`;
        const child = runIn(workspace, [...hostedCommand, dialect, partition], {
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          AGENT: '1',
          CLAUDECODE: '1',
        });
        expect(child.exitCode, `${partition}: ${child.stderr}${child.stdout}`).toBe(0);
        expect(JSON.parse(readFileSync(invocation, 'utf8'))).toEqual({
          args: ['test', '.integration.test.ts', '--timeout=60000', `--shard=${shard}`],
          cwd,
          dialect,
          agent: '0',
          claude: '0',
          version: Bun.version,
        });
        expect(child.ran.length).toBeGreaterThan(0);
        return child.ran;
      });
      expect(sharded.sort()).toEqual(whole.ran);
      return whole.ran;
    }
    const dialects = ['sqlite', 'postgres'];
    const current = dialects.map((dialect) => ({ dialect, paths: recordedPaths(dialect) }));
    mkdirSync(dirname(join(cwd, nested)), { recursive: true });
    for (const path of [nested, control])
      writeFileSync(join(cwd, path), recordingTest(workspace.log, path));
    for (const { dialect, paths } of current) {
      expect(recordedPaths(dialect)).toEqual([...paths, `${nested} ${dialect}`].sort());
    }
  }, 60_000);

  test('The three hosted partitions reproduce each local dialect', () => {
    const workspace = createWorkspace((log) => ({
      [join(authDirectory, 'project.json')]: project(authProject, [
        'test-integration',
        'test-browser',
      ]),
      [join(authDirectory, 'src/a.integration.test.ts')]: recordingTest(log, 'auth-a'),
      [join(authDirectory, 'src/b.integration.test.ts')]: recordingTest(log, 'auth-b'),
      [join(authDirectory, 'src/future.browser.test.ts')]: recordingTest(log, 'auth-browser'),
      [join(authDirectory, 'outside/unused.browser.test.ts')]: recordingTest(log, 'outside-source'),
      'libs/new/project.json': project('new', ['test-integration']),
      'libs/new/src/nested/new.integration.test.ts': recordingTest(log, 'new-integration'),
      'apps/ui/project.json': project('ui', ['test-browser']),
      'apps/ui/src/new.browser.test.ts': recordingTest(log, 'ui-browser'),
    }));
    for (const dialect of ['sqlite', 'postgres']) {
      const whole = runGate(workspace, dialect);
      expect(whole.exitCode, whole.stderr).toBe(0);
      const expected = (names: string[]) => names.map((name) => `${name} ${dialect}`);
      expect(whole.ran).toEqual(
        expected(['auth-a', 'auth-b', 'auth-browser', 'new-integration', 'ui-browser']),
      );
      const hosted = [...authPartitions, 'rest'].map((partition) =>
        runIn(workspace, [...hostedCommand, dialect, partition]),
      );
      expect(
        hosted.flatMap((child) => child.ran).sort(),
        `hosted executions on ${dialect}`,
      ).toEqual(whole.ran);
      expect(hosted.map((child) => child.exitCode)).toEqual([0, 0, 0]);
      expect(hosted[2]?.ran).toEqual(expected(['auth-browser', 'new-integration', 'ui-browser']));
    }
  }, 60_000);

  test('Hosted dispatch rejects invalid inputs and propagates child failures', () => {
    const workspace = createWorkspace((log) => ({
      [join(authDirectory, 'project.json')]: project(authProject, ['test-integration']),
      [join(authDirectory, 'src/a.integration.test.ts')]: recordingTest(log, 'auth', 'true'),
      'libs/new/project.json': project('new', ['test-integration']),
      'libs/new/src/new.integration.test.ts': recordingTest(
        log,
        'integration',
        "dialect === 'sqlite'",
      ),
      'apps/ui/project.json': project('ui', ['test-browser']),
      'apps/ui/src/ui.browser.test.ts': recordingTest(log, 'browser', "dialect === 'postgres'"),
    }));
    for (const args of [
      [],
      ['sqlite'],
      ['mysql', 'rest'],
      ['sqlite', 'unknown'],
      ['postgres', 'rest', 'extra'],
    ]) {
      const invalid = runIn(workspace, [...hostedCommand, ...args]);
      expect(invalid.stderr).toContain(`invalid integration coordinate ${JSON.stringify(args)}`);
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.ran).toEqual([]);
    }
    const shard = runIn(workspace, [...hostedCommand, 'sqlite', 'auth-1']);
    expect(shard.ran).toEqual(['auth sqlite']);
    expect(shard.exitCode).not.toBe(0);
    for (const dialect of ['sqlite', 'postgres']) {
      const rest = runIn(workspace, [...hostedCommand, dialect, 'rest']);
      expect(rest.ran).toEqual([`browser ${dialect}`, `integration ${dialect}`]);
      expect(rest.exitCode).not.toBe(0);
    }
  }, 60_000);
});

test('[p20] required CI counts distinguish shard executions from polls and cache hits', async () => {
  const workspace = createWorkspace((log) => ({
    'shard.ts': `import {appendFileSync, readFileSync} from 'node:fs';
      const path = ${JSON.stringify(log)};
      appendFileSync(path, Bun.argv.at(-1) + '\\n');
      const deadline = Date.now() + 10000;
      while (readFileSync(path, 'utf8').trim().split('\\n').length < 2) {
        if (Date.now() > deadline) throw new Error('shards did not overlap');
        await Bun.sleep(10);
      }`,
    [join(authDirectory, 'project.json')]: JSON.stringify({
      name: authProject,
      targets: {
        'test-integration': {
          cache: true,
          inputs: ['{projectRoot}/project.json'],
          options: { command: 'bun ./shard.ts', cwd: '.' },
        },
      },
    }),
  }));
  const observe = async (attempt: string, partition: string) => {
    const coordinate = ['sqlite', partition];
    const child = Bun.spawn([process.execPath, ...hostedCommand, ...coordinate], {
      cwd: workspace.directory,
      env: {
        ...Object.fromEntries(
          Object.entries(Bun.env).filter(([name]) => !/^(NX_|PUNI_GATE_|GITHUB_)/u.test(name)),
        ),
        NX_DAEMON: 'false',
        NX_NO_CLOUD: 'true',
        GITHUB_RUN_ID: '42',
        GITHUB_JOB: 'integration',
        GITHUB_WORKSPACE: workspace.directory,
        GITHUB_RUN_ATTEMPT: attempt,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code, stdout + stderr).toBe(0);
    const lines = stdout.split('\n').filter((line) => line.startsWith('puni observation '));
    expect(lines).toHaveLength(1);
    const row = JSON.parse((lines[0] ?? '').slice('puni observation '.length)) as {
      tasks: [{ task: string; startMs: number; durationMs: number; status: string }];
      started: number;
      ended: number;
      executions: number;
    };
    expect(row).toMatchObject({
      coordinate: coordinate.join('/'),
      run: '42',
      attempt,
      job: 'integration',
    });
    expect(row.tasks).toHaveLength(1);
    expect(row.tasks[0].task).toBe(authProject + ':test-integration');
    expect(row.tasks[0].startMs).toBeGreaterThanOrEqual(row.started);
    expect(row.tasks[0].startMs + row.tasks[0].durationMs).toBeLessThanOrEqual(row.ended);
    if (attempt === '2') expect(row.tasks[0].status).toContain('cache');
    return row;
  };
  const [left, right] = await Promise.all(
    authPartitions.map((partition) => observe('1', partition)),
  );
  if (!left || !right) throw new Error('missing shard observation');
  const [a, b] = [left.tasks[0], right.tasks[0]];
  expect(Math.max(a.startMs, b.startMs)).toBeLessThan(
    Math.min(a.startMs + a.durationMs, b.startMs + b.durationMs),
  );
  const retry = await observe('2', 'auth-1');
  expect([left.executions, right.executions, retry.executions]).toEqual([1, 1, 0]);
  expect(readFileSync(workspace.log, 'utf8').trim().split('\n').sort()).toEqual([
    '--shard=1/2',
    '--shard=2/2',
  ]);
}, 60_000);
