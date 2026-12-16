import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { readWhenRemedy } from '@puni-monorepo/shared-checkout';
import { readFirstRemedy, scopeRemedy } from '@puni-monorepo/shared-nx';
import { readInvocation as readProgramInvocation } from '@puni-monorepo/shared-command';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import {
  type PuniServiceCallEnv,
  envOutsideCall,
  PuniCallCloseFailed,
  type PuniServiceTable,
} from '@puni-monorepo/shared-service';
import { reportFailure } from '@puni-monorepo/shared-failures';
import { DiBag } from 'di-bag';
import { createPuniContainer, type PuniContainer, puniHostOf } from './composition';
import {
  type PuniCliEnv,
  type PuniCommandSelection,
  localCliEnv,
  type PuniCliServiceHost,
  type PuniAllCommandSignatures,
  runProcess,
  runPuni,
} from './main';
import { PuniCommandCloseFailed } from './failures';
import { makeStateRepository } from './repository.test-host';
import { puniProgram } from './root-parser';

const scratchDirectories = removeScratchDirectoriesAfterEach();

function readInvocation(args: readonly string[], stdout: (text: string) => void) {
  return readProgramInvocation(puniProgram, args, stdout);
}

let container: PuniContainer;

beforeAll(() => {
  container = createPuniContainer();
});

afterAll(async () => {
  await container.close();
});

function collect(run: (stdout: (text: string) => void) => unknown): string {
  let printed = '';
  run((text) => {
    printed += text;
  });
  return printed;
}

async function runIn(
  cwd: string,
  args: readonly string[],
): Promise<{ code: number; printed: string; errors: string }> {
  let printed = '';
  let errors = '';
  const code = await runPuni(
    args,
    {
      cwd,
      stdout: (text) => {
        printed += text;
      },
      stderr: (text) => {
        errors += text;
      },
    },
    puniHostOf(container),
  );
  return { code, printed, errors };
}

describe('[p10] runPuni', () => {
  test.each(['navigator', 'dash'] as const)(
    'a bare %s prints its group help and exits 0',
    async (group) => {
      expect(await runIn('.', [group])).toEqual({
        code: 0,
        printed: collect((stdout) => readInvocation([group, '--help'], stdout)),
        errors: '',
      });
    },
  );

  test.each([
    'burokrat',
    'burokrat wiki',
    'dash ops',
    'navigator plan',
    'navigator research',
    'navigator progress',
    'dash run',
    'dash progress',
    'dash resources',
    'dash release',
    'dash ci',
    'dash admission',
    'dash authority',
    'dash mcp',
    'dash auth',
    'dash pool',
    'dash ui',
    'burokrat repo',
    'burokrat adr',
    'burokrat record',
    'burokrat change',
    'burokrat assess',
    'burokrat review',
    'burokrat skills',
    'workflow',
  ])('a bare %s prints its help and exits 0', async (line) => {
    const path = line.split(' ');
    expect(await runIn('.', path)).toEqual({
      code: 0,
      printed: collect((stdout) => readInvocation([...path, '--help'], stdout)),
      errors: '',
    });
  });

  test('wiki map reads the projects through the composed Nx project source, and no command', async () => {
    const root = makeStateRepository(scratchDirectories);
    const map = await runIn(root, ['burokrat', 'wiki', 'map']);
    expect(map).toMatchObject({ code: 0, errors: '' });
    expect(map.printed).toContain('- changing the app: `puni burokrat wiki map app`\n');
    expect(map.printed).not.toContain('puni burokrat check');
    expect((await runIn(root, ['burokrat', 'wiki', 'map', 'app'])).printed).toContain(
      '- changing one: [one](apps/one/src/index.ts)\n',
    );
  });

  test('wiki glossary prints a term found by its alias, and the map links the glossary', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'wiki/concepts/glossary.md',
      '---\npuni-doc-type: wiki-page\ntitle: Glossary\nread-when: naming a shared concept\n---\n\n## Run\n\nOne execution of a workflow.\n\n- Aliases: workflow run\n',
    );
    expect(await runIn(root, ['burokrat', 'wiki', 'glossary', 'Workflow-Run'])).toEqual({
      code: 0,
      printed:
        '# Run\n\nworkflow run is an alias of Run.\n\nOne execution of a workflow.\n\n- Aliases: workflow run\n- Entry: wiki/concepts/glossary.md#run\n',
      errors: '',
    });
    expect((await runIn(root, ['burokrat', 'wiki', 'map'])).printed).toContain(
      '- naming a shared concept: [Glossary](wiki/concepts/glossary.md)\n',
    );
  });

  test('wiki map refuses defective inputs with one error line and exit 1', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeFileSync(join(root, 'apps/one/project.json'), JSON.stringify({ name: 'one' }));
    expect(await runIn(root, ['burokrat', 'wiki', 'map'])).toEqual({
      code: 1,
      printed: '',
      errors: `error: apps/one/project.json: project one has no metadata.readWhen; fix: ${readWhenRemedy}; apps/one/project.json: project one metadata.readFirst is missing; fix: ${readFirstRemedy}; apps/one/project.json: project one has no scope:<name> tag; fix: ${scopeRemedy}\n`,
    });
  });

  test('check judges with the live command tree and exits 1 on findings', async () => {
    const root = makeStateRepository(scratchDirectories);
    const run = await runIn(root, ['burokrat', 'check']);
    expect(run.code).toBe(1);
    expect(run.printed).toContain('agents.exists AGENTS.md: is missing; fix: ');
  });

  test('check --project naming no project exits 2 with one error line', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeFileSync(join(root, 'project.json'), JSON.stringify({ name: 'workspace' }));
    expect(await runIn(root, ['burokrat', 'check', '--project', 'nope'])).toEqual({
      code: 2,
      printed: '',
      errors: 'error: no project named nope; the projects are workspace, one\n',
    });
  });
});

describe('[p20] runPuni tells what the line selected', () => {
  test.each([
    [['burokrat', 'check'], 'burokrat check'],
    [['burokrat'], 'help'],
    [['--version'], 'printed'],
    [['nope'], 'refused'],
  ] as const)('%j selects %s', async (args, expected) => {
    const selections: PuniCommandSelection[] = [];
    await runPuni(
      args,
      { cwd: '/', stdout: () => undefined, stderr: () => undefined },
      puniHostOf(container),
      (selection) => {
        selections.push(selection);
      },
    );
    expect(selections).toEqual([expected]);
  });
});

describe('[p20] runProcess', () => {
  test('a command failure and a failed close are one failure whose report reaches each root cause', async () => {
    const rootCause = new Error('the root of the command failure');
    const commandFailure = new Error('the command failed', { cause: rootCause });
    const closeFailure = new Error('the services did not close');
    const services = {
      'burokrat check': { name: 'burokrat check', run: () => Promise.reject(commandFailure) },
    } as unknown as PuniServiceTable<PuniAllCommandSignatures>;
    const container = DiBag.createBuilder()
      .withServices({
        serviceEnv: DiBag.providerWithLifetime({
          provider: envOutsideCall,
          lifetime: 'scoped:one-per-container',
        }),
        clock: () => ({ now: () => new Date(0) }),
        puniServices: () => services,
      })
      .buildContainer();
    const argv = process.argv;
    const exitCode = process.exitCode;
    process.argv = [...argv.slice(0, 2), 'burokrat', 'check'];
    let caught: unknown;
    try {
      await runProcess(() => undefined, {
        host: {
          openCall: (env) =>
            container.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
          clock: container.resolve('clock'),
          puniVersion: '0.0.0',
        },
        close: () => Promise.reject(closeFailure),
      });
    } catch (thrown) {
      caught = thrown;
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
    }
    expect(caught instanceof PuniCommandCloseFailed).toBe(true);
    const reporting = reportFailure(caught);
    if (!reporting.reported) throw new Error(reporting.reason);
    const children = reporting.reports.diagnostic.children ?? [];
    const firstLines = Object.fromEntries(
      children.map((child) => [
        child.path,
        Array.isArray(child.stack) ? child.stack[0] : undefined,
      ]),
    );
    expect(firstLines).toMatchObject({
      '$.cause.errors[0]': `Error: ${commandFailure.message}`,
      '$.cause.errors[0].cause': `Error: ${rootCause.message}`,
      '$.cause.errors[1]': `Error: ${closeFailure.message}`,
    });
  });

  test('a command failure and a rejected disposer are reported together, the command first', async () => {
    const commandFailure = new Error('the command failed');
    const closeFailure = new Error('the disposer failed');
    const failingServices = {
      'burokrat check': { name: 'burokrat check', run: () => Promise.reject(commandFailure) },
    } as unknown as PuniServiceTable<PuniAllCommandSignatures>;
    const failing = DiBag.createBuilder()
      .withServices({
        serviceEnv: DiBag.providerWithLifetime({
          provider: envOutsideCall,
          lifetime: 'scoped:one-per-container',
        }),
        clock: () => ({ now: () => new Date(0) }),
        puniServices: DiBag.providerWithDisposal({
          provider: () => failingServices,
          disposeService: () => Promise.reject(closeFailure),
        }),
      })
      .buildContainer();
    const argv = process.argv;
    const exitCode = process.exitCode;
    process.argv = [...argv.slice(0, 2), 'burokrat', 'check'];
    try {
      await rejects(
        runProcess(() => undefined, {
          host: {
            openCall: (env) =>
              failing.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
            clock: failing.resolve('clock'),
            puniVersion: '0.0.0',
          },
          close: () => failing.close(),
        }),
        (caught: unknown) =>
          caught instanceof PuniCallCloseFailed &&
          caught.cause instanceof AggregateError &&
          caught.cause.errors[0] === commandFailure &&
          JSON.stringify(reportFailure(caught)).includes(closeFailure.message),
      );
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
    }
  });
});

describe('[p20] runPuni runs each command in its own call', () => {
  function spyCalls() {
    const opened: PuniServiceCallEnv[] = [];
    let closed = 0;
    const verdict = { findings: [], summary: 'system-state, 1 rule', newer: undefined };
    const services = {
      'burokrat check': { name: 'burokrat check', run: () => Promise.resolve({ output: verdict }) },
    } as unknown as PuniServiceTable<PuniAllCommandSignatures>;
    const host: PuniCliServiceHost = {
      openCall: (env) => {
        opened.push(env);
        return {
          resolve: () => services,
          close: () => {
            closed += 1;
            return Promise.resolve();
          },
        };
      },
      clock: { now: () => new Date(0) },
      puniVersion: '0.0.0',
    };
    return { host, opened, closed: () => closed };
  }
  const quiet = { stdout: () => undefined, stderr: () => undefined };
  function restore(
    key: 'PUNI_HOST_ID' | 'PUNI_ACTOR' | 'PUNI_ACTOR_KIND' | 'PUNI_HARNESS',
    value: string | undefined,
  ) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }

  test('opens one call whose env is rooted at the working directory, then closes it', async () => {
    const calls = spyCalls();
    const cliEnv: PuniCliEnv = {
      host: { id: 'ci', platform: 'linux', labels: {} },
      actor: { kind: 'agent', id: 'reviewer' },
      secrets: {},
    };

    const code = await runPuni(
      ['burokrat', 'check'],
      { cwd: '/work', ...quiet },
      calls.host,
      () => undefined,
      cliEnv,
    );

    expect(code).toBe(0);
    expect(calls.opened).toEqual([{ ...cliEnv, workspace: { root: '/work' } }]);
    expect(calls.closed()).toBe(1);
  });

  test('opens no call for help, a version or a refused line', async () => {
    const calls = spyCalls();
    for (const args of [['burokrat'], ['--version'], ['nope']]) {
      await runPuni(args, { cwd: '/work', ...quiet }, calls.host);
    }
    expect(calls.opened).toEqual([]);
  });

  test('names the host local and the actor by its user unless PUNI_HOST_ID or PUNI_ACTOR names them', () => {
    const saved = { host: process.env['PUNI_HOST_ID'], actor: process.env['PUNI_ACTOR'] };
    try {
      restore('PUNI_HOST_ID', undefined);
      restore('PUNI_ACTOR', undefined);
      expect(localCliEnv()).toMatchObject({
        host: { id: 'local' },
        actor: { kind: 'agent', id: userInfo().username },
        secrets: {},
      });
      process.env['PUNI_HOST_ID'] = 'runner-3';
      process.env['PUNI_ACTOR'] = 'ci';
      expect(localCliEnv()).toMatchObject({ host: { id: 'runner-3' }, actor: { id: 'ci' } });
    } finally {
      restore('PUNI_HOST_ID', saved.host);
      restore('PUNI_ACTOR', saved.actor);
    }
  });

  test('says the caller is an agent unless PUNI_ACTOR_KIND names its kind outright', () => {
    const saved = { kind: process.env['PUNI_ACTOR_KIND'], harness: process.env['PUNI_HARNESS'] };
    try {
      restore('PUNI_ACTOR_KIND', undefined);
      restore('PUNI_HARNESS', undefined);
      expect(localCliEnv().actor.kind).toBe('agent');
      process.env['PUNI_HARNESS'] = 'claude-code';
      expect(localCliEnv().actor.kind).toBe('agent');
      process.env['PUNI_ACTOR_KIND'] = 'worker';
      expect(localCliEnv().actor.kind).toBe('worker');
      process.env['PUNI_ACTOR_KIND'] = 'person';
      expect(localCliEnv().actor.kind).toBe('person');
      process.env['PUNI_ACTOR_KIND'] = 'robot';
      throws(() => localCliEnv(), {
        message: 'PUNI_ACTOR_KIND is robot; it names the caller as person, agent or worker',
      });
    } finally {
      restore('PUNI_ACTOR_KIND', saved.kind);
      restore('PUNI_HARNESS', saved.harness);
    }
  });
});
