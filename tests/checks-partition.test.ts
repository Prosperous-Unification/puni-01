import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import manifest from '../package.json';

const scratch = removeScratchDirectoriesAfterEach();
const root = new URL('../', import.meta.url).pathname;
const check = 'puni-bur-check';
const links = 'puni-bur-links';

test('[p10] hosted checks partition the local affected task graph on committed ranges', () => {
  const directory = scratch.createDirectory('puni-checks-partition-');
  // A nested Nx must discover this Git range and graph independently of workspace:test.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('NX_')),
  );
  function output(args: string[], environment = env) {
    const child = Bun.spawnSync(args, {
      cwd: directory,
      env: {
        ...environment,
        PATH: `${directory}:${process.env['PATH'] ?? ''}`,
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
        NX_DAEMON: 'false',
        NX_NO_CLOUD: 'true',
        NX_ISOLATE_PLUGINS: 'false',
        FORCE_COLOR: '0',
      },
    });
    if (child.exitCode !== 0)
      throw new Error(`${args.join(' ')}: ${child.stdout.toString()} ${child.stderr.toString()}`);
    return child.stdout.toString().trim();
  }
  // Capture Bun's actual Nx arguments once, then request a task graph for each selector and range.
  const scripts = { ...manifest.scripts };
  for (const name of ['gate:commits', 'bun:check', 'gate:format', 'gate:dead-code'] as const)
    scripts[name] = 'true';
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({ name: 'workspace', private: true, scripts, nx: { includedScripts: [] } }),
  );
  symlinkSync(join(root, 'scripts'), join(directory, 'scripts'), 'dir');
  writeFileSync(
    join(directory, 'nx'),
    `#!${process.execPath}\nconsole.log(JSON.stringify(Bun.argv.slice(2)));\n`,
    { mode: 0o755 },
  );
  function selectors(command: string): string[][] {
    const script = /^bun run ([\w:-]+)$/u.exec(command)?.[1];
    if (!script) throw new Error(`invalid gate command ${command}`);
    const selectorEnv = { ...env };
    delete selectorEnv['PUNI_GATE_CAPTURE'];
    return output([process.execPath, 'run', script], selectorEnv)
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
  }
  const workflow = Bun.YAML.parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: { part: { strategy: { matrix: { include: { part: string; affected: string }[] } } } };
  };
  const partitions = workflow.jobs.part.strategy.matrix.include
    .filter(({ part }) => part.startsWith('checks'))
    .map(({ part, affected }) => ({
      part,
      selectors: selectors(affected),
    }));
  const reference = selectors(process.env['CHECKS_REFERENCE'] || 'bun run gate:checks:affected');
  const members = partitions.flatMap((row) =>
    row.selectors.flatMap((args) =>
      args
        .filter((arg) => arg.startsWith('--exclude=*,!'))
        .flatMap((arg) =>
          arg
            .slice('--exclude=*,!'.length)
            .split(',!')
            .map((glob) => glob.replace('*', 'fixture')),
        ),
    ),
  );
  const dependency = members[0];
  if (!dependency) throw new Error('no named project-check partition');

  function addProject(name: string, dependencies: string[] = []) {
    const folder = name === 'workspace' ? directory : join(directory, name);
    mkdirSync(folder, { recursive: true });
    const target = { command: 'exit 1' };
    writeFileSync(
      join(folder, 'project.json'),
      JSON.stringify({
        name,
        implicitDependencies: dependencies,
        targets: { [check]: target, ...(name === 'workspace' ? { [links]: target } : {}) },
      }),
    );
  }
  function commit(label: string) {
    output(['git', 'add', '.']);
    output([
      'git',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      label,
    ]);
    return output(['git', 'rev-parse', 'HEAD']);
  }
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  writeFileSync(join(directory, '.gitignore'), 'node_modules\n.nx\nscripts\nnx\n');
  writeFileSync(join(directory, 'nx.json'), '{}');
  output(['git', 'init', '-q', '-b', 'main']);
  const projects = ['workspace', 'remainder', ...members, 'dependent', 'untouched'];
  for (const name of projects) addProject(name, name === 'dependent' ? [dependency] : []);
  let base = commit('base');

  function prove(
    label: string,
    changed: string[],
    expected: string[],
    options: { requiresEveryPartition?: boolean } = {},
  ) {
    for (const name of changed) {
      writeFileSync(join(directory, name === 'workspace' ? '.' : name, 'change.txt'), label);
    }
    const head = commit(label);
    function tasks(args: string[]) {
      const graph = JSON.parse(
        output([
          join(directory, 'node_modules/.bin/nx'),
          ...args,
          `--base=${base}`,
          `--head=${head}`,
          '--graph=stdout',
        ]),
      ) as { tasks: { tasks: Record<string, unknown> } };
      return Object.keys(graph.tasks.tasks);
    }
    const baseline = reference.flatMap(tasks).sort();
    const expectedTasks = expected.map((name) => `${name}:${check}`);
    if (expected.includes('workspace')) expectedTasks.push(`workspace:${links}`);
    expect(baseline).toEqual(expectedTasks.sort());
    const rows = partitions.map((row) => {
      const selected = row.selectors.flatMap(tasks);
      if (options.requiresEveryPartition)
        expect(selected.some((task) => task.endsWith(`:${check}`))).toBe(true);
      return { row: row.part, selected };
    });
    expect(rows.flatMap(({ selected }) => selected).sort()).toEqual(baseline);
    console.log(
      JSON.stringify({
        label,
        base,
        head,
        expectedTasks,
        referenceCount: baseline.length,
        rows: rows.map(({ row, selected }) => ({ row, count: selected.length, selected })),
      }),
    );
    base = head;
    return rows;
  }
  prove('narrow', ['untouched'], ['untouched']);
  prove('broad partial', ['workspace', ...members], ['workspace', ...members, 'dependent'], {
    requiresEveryPartition: true,
  });
  prove('all projects', projects, projects, { requiresEveryPartition: true });
  prove('dependency', [dependency], [dependency, 'dependent']);
  addProject('future');
  const added = prove('new unmatched project', ['future'], ['future']);
  expect(added.find(({ row }) => row === 'checks')?.selected).toEqual([`future:${check}`]);
}, 60_000);
