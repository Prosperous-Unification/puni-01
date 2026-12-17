import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import type { PuniConvergeNode } from '@puni-monorepo/shared-converge';
import {
  createConvergePlay,
  createTestVmApply,
  type PuniConvergePlayTools,
} from './converge-play.resource';
import { type PuniInfraTestStamp, quickBase, stampRefusal } from './infra-tests';
import { createOpsServices } from './ops-services.feature';
import { unusedTestServicesCommands } from './services-docker.test-host';

const real: PuniConvergeNode = {
  name: 'm1plat1',
  type: 'plat',
  isTestMachine: false,
  puniManaged: true,
  ssh: 'm1plat1',
  address: '192.0.2.4',
};

const testVm: PuniConvergeNode = {
  ...real,
  name: 't9plat1',
  isTestMachine: true,
  puniManaged: false,
  address: '127.0.0.1',
};

const passing: PuniInfraTestStamp = {
  type: 'plat',
  scope: 'full',
  tree: 'tree1',
  commit: 'c1',
  at: '2026-12-09T00:00:00.000Z',
  passed: true,
  steps: [
    'apply',
    'a second apply changes nothing',
    'verify: just right',
    'after the breaks, a full apply changes nothing',
    'after the breaks, verify: just right',
  ].map((step) => ({ step, verdict: 'passed' as const })),
};

const gate = (stamp: unknown, node: PuniConvergeNode = real) =>
  stampRefusal({
    node,
    tree: 'tree1',
    path: '/cache/puni/infra-tests/plat.json',
    stampText: stamp === undefined ? undefined : JSON.stringify(stamp),
  });

describe('[p10] the stamp a real apply needs', () => {
  test('a passing test of the type at the same tree lets a real node through', () => {
    expect(gate(passing)).toBeUndefined();
  });

  test('a scenario not run fails nothing', () => {
    expect(
      gate({ ...passing, steps: [...passing.steps, { step: 'scenario', verdict: 'not run' }] }),
    ).toBeUndefined();
  });

  test('a test machine needs no stamp', () => {
    expect(gate(undefined, testVm)).toBeUndefined();
  });

  test.each<[string, unknown, string]>([
    ['no stamp', undefined, '/cache/puni/infra-tests/plat.json does not exist'],
    ['a stamp that is not JSON', '{', 'is not JSON'],
    ['a stamp of another type', { ...passing, type: 'bast' }, 'is the stamp of bast, not plat'],
    [
      'a stamp at another tree',
      { ...passing, tree: 'tree0', commit: 'c0' },
      'the last full test of plat ran at another tree (tree0, commit c0)',
    ],
    [
      'a failed stamp',
      { ...passing, passed: false, steps: [{ step: 'verify', verdict: 'failed' }] },
      'says the test of plat failed (verify)',
    ],
    [
      'a stamp saying passed over a failed step',
      { ...passing, steps: [{ step: 'second apply', verdict: 'failed' }] },
      'failed (second apply)',
    ],
    ['a stamp with no steps', { ...passing, steps: undefined }, 'holds no list of steps'],
    [
      'a passing stamp missing a step every test takes',
      { ...passing, steps: [{ step: 'apply', verdict: 'passed' }] },
      'did not pass a second apply changes nothing, verify: just right, after the breaks, a full apply changes nothing, after the breaks, verify: just right',
    ],
    [
      'a passing stamp without the steps after the breaks',
      { ...passing, steps: passing.steps.slice(0, 3) },
      'did not pass after the breaks, a full apply changes nothing, after the breaks, verify: just right',
    ],
    ['a passing stamp of no steps', { ...passing, steps: [] }, 'did not pass apply'],
    ['a stamp of no scope', { ...passing, scope: undefined }, 'says neither scope: full nor quick'],
    [
      "a quick test's passing stamp",
      { ...passing, scope: 'quick', base: 'c0' },
      "is a quick test's (--quick: it broke only the cases of the roles changed since c0, and ran no scenario), which never lets a real node through",
    ],
  ])('%s refuses a real node, naming the command to run', (_, stamp, said) => {
    const refusal =
      typeof stamp === 'string'
        ? stampRefusal({ node: real, tree: 'tree1', path: '/s', stampText: stamp })
        : gate(stamp);
    expect(refusal).toContain(said);
    expect(refusal).toContain(
      'run puni dash ops vm test plat at this commit first, without --quick',
    );
    expect(refusal).toContain('m1plat1 is a real node');
  });

  test("a quick test's stamp at this tree is named when the full test's refuses", () => {
    const refusal = stampRefusal({
      ...{ node: real, tree: 'tree1', path: '/s' },
      stampText: JSON.stringify({ ...passing, tree: 'tree0' }),
      quickText: JSON.stringify({ ...passing, scope: 'quick', base: 'c0' }),
    });
    expect(refusal).toContain(
      'a quick test (--quick) of plat ran at this tree, and a quick test never lets a real node through',
    );
    expect(
      stampRefusal({
        ...{ node: real, tree: 'tree1', path: '/s', stampText: JSON.stringify(passing) },
        quickText: JSON.stringify({ ...passing, scope: 'quick', base: 'c0' }),
      }),
    ).toBeUndefined();
  });
});

describe('[p10] what a quick test compares against', () => {
  const base = (stamp: unknown) =>
    quickBase('plat', '/s/plat.json', stamp === undefined ? undefined : JSON.stringify(stamp));

  test("the commit of the full test's stamp, whatever its tree, once it passed", () => {
    expect(base({ ...passing, tree: 'tree0' })).toEqual({ commit: 'c1' });
  });

  test.each<[string, unknown, string]>([
    ['no stamp', undefined, '/s/plat.json does not exist'],
    ['a failed full test', { ...passing, passed: false }, 'says the test of plat failed'],
    ['a stamp of another type', { ...passing, type: 'bast' }, 'is the stamp of bast, not plat'],
    [
      'a passing stamp over a failed step',
      { ...passing, steps: [...passing.steps, { step: 'break x', verdict: 'failed' }] },
      'failed (break x)',
    ],
    ["a quick test's stamp", { ...passing, scope: 'quick' }, "is a quick test's"],
    ['a stamp of no scope', { ...passing, scope: undefined }, 'says neither scope'],
  ])('%s refuses, naming the full test to run', (_, stamp, said) => {
    const read = base(stamp);
    expect('problem' in read ? read.problem : '').toContain(said);
    expect('problem' in read ? read.problem : '').toContain(
      'run puni dash ops vm test plat without --quick first',
    );
  });
});

/** The converge service over a node, whose stamp gate says `refusal`; what it ran, in order. */
async function convergeWith(
  node: PuniConvergeNode,
  input: { readonly apply: boolean },
  refusal: string | undefined,
) {
  const ran: string[] = [];
  const services = createOpsServices({
    infraTestRecords: {} as never,
    k9sSessions: {} as never,
    testServicesCommands: unusedTestServicesCommands,
    nodeShell: {} as never,
    nodeInventory: {} as never,
    dashOpsConvergeHost: {
      collector: () => Promise.resolve('http://127.0.0.1:4318'),
      node: () => Promise.resolve(node),
      pin: () => {
        ran.push('pin');
        return Promise.resolve('c1');
      },
      play: () => {
        ran.push('preview');
        return Promise.resolve({ changed: [], digest: 'd', log: '/l' });
      },
    } as never,
    convergeController: {
      stampGate: (_cwd: string, commit: string, read: PuniConvergeNode) => {
        ran.push(`stamp ${commit} ${read.name}`);
        return refusal;
      },
      newRunState: () => '/state.sqlite',
    } as never,
    testVms: {} as never,
    certificates: {} as never,
    workflowCatalog: {
      list: () => {
        ran.push('workflows');
        return Promise.resolve([]);
      },
    },
    checkoutRegistry: {} as never,
    checkoutFiles: {} as never,
  });
  const outcome = await services['dash ops node converge']
    .run({
      input: { node: node.name, testVms: node.isTestMachine, apply: input.apply, yes: false },
      env: { workspace: { root: '/repo' }, actor: { kind: 'person' } } as never,
    })
    .then(
      () => 'ran',
      (error: unknown) => String(error),
    );
  return { ran, outcome };
}

describe('[p10] converge --apply on a real node', () => {
  test('is refused without a passing stamp, before any workflow starts', async () => {
    const { ran, outcome } = await convergeWith(real, { apply: true }, 'no stamp: run it');
    expect(outcome).toContain('no stamp: run it');
    expect(ran).toEqual(['pin', 'stamp c1 m1plat1']);
  });

  test('goes on to the converge workflow once its stamp passes', async () => {
    const { ran } = await convergeWith(real, { apply: true }, undefined);
    expect(ran).toEqual(['pin', 'stamp c1 m1plat1', 'workflows']);
  });

  test('a preview reads no stamp', async () => {
    const { ran } = await convergeWith(real, { apply: false }, 'no stamp');
    expect(ran).toEqual(['pin', 'preview']);
  });
});

/** Tools for one play whose tree is `/t`, reaching `node`; the stamp gate says `refusal`. */
function playTools(node: PuniConvergeNode, refusal: string | undefined, ran: string[]) {
  const refuse = (reason: string): never => {
    throw new Error(reason);
  };
  return {
    processRunner: {} as never,
    fileSystem: { exists: () => false } as never,
    ambientEnvironment: { variables: () => ({}) },
    home: () => '/home/u',
    testVmsDirectory: () => '/vms',
    refuse,
    node: () => node,
    machineOf: () => refuse('reached the machine pin'),
    releaseCommitted: () => undefined,
    varsOf: () => ({ sha256: '', vars: undefined }),
    withTree: <Value>(
      _cwd: string,
      _commit: string,
      work: (d: string, a: string) => Promise<Value>,
    ) => work('/t', '/t/infra/ansible'),
    runContainer: () => refuse('ran a container'),
    writeLog: () => '/log',
    stamp: () => 's',
    stampGate: (_cwd: string, commit: string, read: PuniConvergeNode) => {
      ran.push(`stamp ${commit} ${read.name}`);
      return refusal;
    },
    placementOf: () => undefined,
  } satisfies PuniConvergePlayTools;
}

describe("[p10] the controller's apply of a real node", () => {
  const approval = {
    ...{ runId: 'r1', node: 'm1plat1', digest: 'd1', commit: 'c1', varsSha256: '' },
    ...{ isTestMachine: false, given: false },
    machine: {
      ...{ address: '192.0.2.4', port: 22, user: 'ops' },
      ...{ knownHosts: ['ssh-ed25519 AAAA'], hostKey: 'h' },
    },
  };
  const env = {
    actor: { kind: 'person', id: 'owner' },
    run: { runId: 'r1', workflow: 'converge', startedAt: '', task: 'apply' },
  } as never;

  test('refuses without a passing stamp, whoever started the run, before any container', async () => {
    const ran: string[] = [];
    const play = createConvergePlay(playTools(real, 'no stamp', ran));
    const said = await play(
      { node: 'm1plat1', inventory: 'records', cwd: '/w' },
      { mode: 'apply', commit: 'c1', telemetry: { endpoint: 'e' }, approval },
      env,
    ).then(
      () => 'played',
      (error: unknown) => String(error),
    );
    expect(said).toContain('no stamp');
    expect(ran).toEqual(['stamp c1 m1plat1']);
  });

  test('a preview of a real node reads no stamp', async () => {
    const ran: string[] = [];
    const play = createConvergePlay(playTools(real, 'no stamp', ran));
    const said = await play(
      { node: 'm1plat1', inventory: 'records', cwd: '/w' },
      { mode: 'preview', commit: 'c1', telemetry: { endpoint: 'e' } },
      { actor: { kind: 'agent', id: 'a' } } as never,
    ).then(
      () => 'played',
      (error: unknown) => String(error),
    );
    expect(said).toContain('has no Containerfile');
    expect(ran).toEqual([]);
  });
});

describe('[p10] puni dash ops vm test, as a service', () => {
  test('marks the type unproven before it starts, so a test that dies leaves no passing stamp', async () => {
    const written: { readonly passed: boolean; readonly steps: readonly unknown[] }[] = [];
    const services = createOpsServices({
      infraTestRecords: {
        readAnsibleFile: () => {
          throw new Error('qemu died');
        },
        progress: () => ({ path: '/p', write: () => undefined }),
        writeStamp: (stamp: { readonly passed: boolean; readonly steps: readonly unknown[] }) => {
          written.push(stamp);
          return '/s';
        },
        now: () => new Date('2026-12-09T00:00:00Z'),
      } as never,
      nodeShell: {} as never,
      k9sSessions: {} as never,
      testServicesCommands: unusedTestServicesCommands,
      nodeInventory: {} as never,
      dashOpsConvergeHost: { collector: () => Promise.resolve('http://127.0.0.1:4318') } as never,
      convergeController: { pin: () => 'c1', treeOf: () => 'tree1' } as never,
      testVms: {} as never,
      certificates: {} as never,
      workflowCatalog: { list: () => Promise.resolve([]) },
      checkoutRegistry: { locate: () => ({ root: '/repo', type: 'system-state' }) } as never,
      checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
    });
    const said = await services['dash ops vm test']
      .run({
        input: { types: ['plat'], keep: false, quick: false },
        env: { workspace: { root: '/repo' }, actor: { kind: 'agent' } } as never,
      })
      .then(
        () => 'ran',
        (error: unknown) => String(error),
      );
    expect(said).toContain('qemu died');
    expect(written.map((stamp) => stamp.passed)).toEqual([false]);
  });
});

describe('[p10] a quick puni dash ops vm test, as a service', () => {
  const ansible = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible');
  const quickly = (fullStamp: string | undefined) => {
    const written: Readonly<Record<string, unknown>>[] = [];
    const lines: string[] = [];
    const ran: string[] = [];
    const services = createOpsServices({
      infraTestRecords: {
        readAnsibleFile: (_: string, path: string) => readFileSync(join(ansible, path), 'utf8'),
        stampPath: (type: string, scope: string) => `/s/${type}.${scope}.json`,
        stampText: (_: string, scope: string) => (scope === 'full' ? fullStamp : undefined),
        progress: () => ({ path: '/p', write: (line: string) => lines.push(line) }),
        writeStamp: (stamp: Readonly<Record<string, unknown>>) => {
          written.push(stamp);
          return '/s';
        },
        now: () => new Date('2026-12-09T00:00:00Z'),
      } as never,
      nodeShell: {} as never,
      k9sSessions: {} as never,
      testServicesCommands: unusedTestServicesCommands,
      nodeInventory: {} as never,
      dashOpsConvergeHost: { collector: () => Promise.resolve('http://127.0.0.1:4318') } as never,
      convergeController: {
        pin: () => 'c1',
        treeOf: () => 'tree1',
        changedSince: (_: string, base: string, commit: string) => {
          ran.push(`diff ${base} ${commit}`);
          return ['roles/otel_collector/tasks/main.yml'];
        },
      } as never,
      testVms: {
        names: () => {
          ran.push('vm');
          throw new Error('qemu died');
        },
      } as never,
      certificates: {} as never,
      workflowCatalog: { list: () => Promise.resolve([]) },
      checkoutRegistry: { locate: () => ({ root: '/repo', type: 'system-state' }) } as never,
      checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
    });
    const said = services['dash ops vm test']
      .run({
        input: { types: ['plat'], keep: false, quick: true },
        env: { workspace: { root: '/repo' }, actor: { kind: 'agent' } } as never,
      })
      .then(
        (done) => JSON.stringify(done.output),
        (error: unknown) => String(error),
      );
    return { said, written, lines, ran };
  };

  test('with no passing full test, it refuses before any VM starts or any stamp is written', async () => {
    const { said, written, ran } = quickly(undefined);
    expect(await said).toContain(
      'a quick test of plat compares against its last passing full test, and /s/plat.full.json does not exist; run puni dash ops vm test plat without --quick first',
    );
    expect(written).toEqual([]);
    expect(ran).toEqual([]);
  });

  test("compares against the full test's commit, breaks the changed role's cases, and stamps quick", async () => {
    const { said, written, lines, ran } = quickly(JSON.stringify({ ...passing, commit: 'c0' }));
    expect(await said).toContain('qemu died');
    expect(ran).toEqual(['diff c0 c1', 'vm']);
    expect(written[0]).toMatchObject({ type: 'plat', scope: 'quick', base: 'c0', passed: false });
    expect(lines[0]).toBe('quick, against c0: the cases of otel_collector: 2 breaks');
  });
});

describe('[p10] the test apply, which no person approves', () => {
  const testApply = (node: PuniConvergeNode, inventory: 'records' | 'test-vms') => {
    const ran: string[] = [];
    const apply = createTestVmApply({
      ...playTools(node, undefined, ran),
      varsOf: () => {
        ran.push('vars');
        return { sha256: '', vars: undefined };
      },
    });
    return apply(
      { node: node.name, inventory, cwd: '/w' },
      { commit: 'c1', telemetry: { endpoint: 'e' } },
      { actor: { kind: 'agent', id: 'a' } } as never,
    ).then(
      () => ({ said: 'applied', ran }),
      (error: unknown) => ({ said: String(error), ran }),
    );
  };

  test.each<[string, PuniConvergeNode, 'records' | 'test-vms', string]>([
    ['a node of the records', real, 'records', "is not named from the test VMs' inventory"],
    ['a real node, however named', real, 'test-vms', 'm1plat1 is not a test machine'],
    [
      'a test VM whose SSH goes elsewhere',
      { ...testVm, addressRefusal: 't9plat1 resolves to 192.0.2.9, not this host' },
      'test-vms',
      'resolves to 192.0.2.9',
    ],
  ])('refuses %s before reading anything', async (_, node, inventory, said) => {
    const { said: refused, ran } = await testApply(node, inventory);
    expect(refused).toContain(said);
    expect(ran).toEqual([]);
  });
  test.each<[string, readonly string[], string]>([
    ['no role', [], 'names none'],
    ['a role the playbook does not run', ['caddy', 'bastion'], 'names bastion'],
  ])('a repair limited to %s is refused before any container', async (_, roles, said) => {
    const apply = createTestVmApply({
      ...playTools(testVm, undefined, []),
      fileSystem: {
        exists: () => false,
        readText: () => 'roles:\n- guard\n- base\n- role: caddy\n',
      } as never,
    });
    const refused = await apply(
      { node: testVm.name, inventory: 'test-vms', cwd: '/w' },
      { commit: 'c1', telemetry: { endpoint: 'e' }, roles },
      { actor: { kind: 'agent', id: 'a' } } as never,
    ).then(
      () => 'applied',
      (error: unknown) => String(error),
    );
    expect(refused).toContain(
      `an apply limited to roles ${said}, not roles the plat playbook runs (guard, base, caddy)`,
    );
  });
});
