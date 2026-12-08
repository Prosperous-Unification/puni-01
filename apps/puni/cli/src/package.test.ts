import { describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import { fixtureRemotes, removeScratchDirectoriesAfterAll } from '@puni-monorepo/shared-testing';
import cliPackage from '../package.json' with { type: 'json' };

const scratchDirectories = removeScratchDirectoriesAfterAll();
const checkout = new URL('../../../../', import.meta.url).pathname;

/** Runs `argv` in `cwd` and answers its exit code and output, failing loudly when it cannot start. */
function run(argv: readonly string[], cwd: string) {
  const child = Bun.spawnSync([...argv], { cwd, env: { ...process.env, CLAUDECODE: '0' } });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

describe('[p20] the @puni-01/puni package, packed and installed in a project of its own', () => {
  const project = scratchDirectories.createDirectory('puni-package-');
  const packed = scratchDirectories.createDirectory('puni-tarball-');

  test('packs, installs, runs its bin, serves the SDK, and types and runs a repository workflow on LangGraph', () => {
    const pack = run(
      ['bun', 'pm', 'pack', '--destination', packed],
      join(checkout, 'dist/package'),
    );
    expect(pack.code).toBe(0);
    const [tarball] = readdirSync(packed).filter((name) => name.endsWith('.tgz'));
    expect(tarball).toBeDefined();
    writeFileSync(join(project, 'package.json'), '{ "name": "fixture", "type": "module" }\n');
    expect(run(['bun', 'add', join(packed, tarball ?? '')], project).code).toBe(0);

    const version = run([join(project, 'node_modules/.bin/puni'), '--version'], project);
    expect([version.code, version.stdout.trim()]).toEqual([0, cliPackage.version]);

    writeFileSync(
      join(project, 'list.ts'),
      [
        "import { openPuniSdk } from '@puni-01/puni/sdk';",
        'const { puni, close } = openPuniSdk();',
        "const env = { host: { id: 'test', platform: 'linux', labels: {} }, workspace: { root: process.cwd() }, actor: { kind: 'agent', id: 'test' }, secrets: {} } as const;",
        'const { output } = await puni.workflow.list({ input: {}, env });',
        'console.log(JSON.stringify(output.map(({ name }) => name)));',
        'await close();',
        '',
      ].join('\n'),
    );
    const listed = run(['bun', 'list.ts'], project);
    expect([listed.code, listed.stderr]).toEqual([0, '']);
    expect((JSON.parse(listed.stdout) as string[]).toSorted()).toEqual([
      'build',
      'converge',
      'plan',
      'review',
    ]);

    mkdirSync(join(project, 'puni-workflows'));
    writeFileSync(
      join(project, 'puni-workflows/hello.ts'),
      [
        "import { Annotation, END, START, StateGraph, puniChannels, createTask, type PuniGraphWorkflow, type PuniSdk } from '@puni-01/puni/workflow';",
        'const State = Annotation.Root({',
        '  ...puniChannels,',
        "  summary: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),",
        '});',
        'const hello: PuniGraphWorkflow<PuniSdk> = {',
        "  name: 'hello',",
        "  description: 'Check the repository.',",
        '  inputs: {},',
        '  build: (puni) =>',
        '    new StateGraph(State)',
        "      .addNode(...createTask<typeof State.State, typeof State.Update>('check', {",
        '        run: async (_state, env) => ({ summary: (await puni.burokrat.check({ input: {}, env })).output.summary }),',
        '      }))',
        "      .addEdge(START, 'check')",
        "      .addEdge('check', END),",
        '};',
        'export default hello;',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(project, 'puni.json'),
      formatRegistry('system-state', fixtureRemotes, 5, new Map()),
    );
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
    expect(run(['git', 'init', '-q'], project).code).toBe(0);
    const ran = run(
      [
        join(project, 'node_modules/.bin/puni'),
        'workflow',
        'run',
        'hello',
        '--state',
        '../hello.sqlite',
      ],
      project,
    );
    expect([ran.code, ran.stderr]).toEqual([0, '']);
    expect(JSON.parse(ran.stdout)).toMatchObject({
      status: 'done',
      outputs: { summary: expect.stringMatching(/^system-state, /u) as unknown },
    });

    writeFileSync(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          target: 'esnext',
          noEmit: true,
          skipLibCheck: true,
          types: ['bun-types'],
        },
        files: ['puni-workflows/hello.ts'],
      }),
    );
    const typed = run([join(checkout, 'node_modules/.bin/tsc'), '-p', 'tsconfig.json'], project);
    expect([typed.code, typed.stdout]).toEqual([0, '']);
    writeFileSync(
      join(project, 'puni-workflows/hello.ts'),
      "import type { PuniSdk } from '@puni-01/puni/workflow';\ndeclare const puni: PuniSdk;\nvoid puni.burokrat.nope;\n",
    );
    const mistyped = run([join(checkout, 'node_modules/.bin/tsc'), '-p', 'tsconfig.json'], project);
    expect(mistyped.code).not.toBe(0);
    expect(mistyped.stdout).toContain("Property 'nope' does not exist");
  }, 120_000);
});
