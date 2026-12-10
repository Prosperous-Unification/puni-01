import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import type { PuniOpsVerifyOutcome } from './contract';
import { createInfraTestRecords } from './infra-test-records.resource';
import { type PuniInfraTestTools, scenarioArguments, testNodeType } from './infra-test-run';
import { createTestVms } from './test-vms.resource';
import { filledTestVars } from './test-vars';
import type { PuniCaseFile, PuniVerifyCase } from './verify-cases';

const caseOf = (id: string, extra: Partial<PuniVerifyCase> = {}): PuniVerifyCase => ({
  id,
  leaf: '040.2',
  claim: 'c',
  probe: { kind: 'file', path: `/x/${id}` },
  expect: { exists: true },
  ...extra,
});

const verdict = (failing: readonly string[]): PuniOpsVerifyOutcome => ({
  ...(failing.includes('unreached') ? { failed: 'the node was not reached' } : {}),
  node: 't9bast1',
  justRight: failing.length === 0,
  preview: { changed: [], upkeep: [], log: '/l' },
  cases: ['bast.a', 'bast.b', 'bast.c'].map((id) => ({
    id,
    leaf: '040.2',
    claim: 'c',
    passed: !failing.includes(id),
  })),
  inventory: [],
  scenarios: [],
  log: '/l',
});

/**
 * A test of bast over fakes: each break run makes the cases `breaks` names for it fail until the
 * next apply repairs them. What ran, in order, is kept.
 */
function harness(
  file: PuniCaseFile,
  breaks: Readonly<Record<string, readonly string[]>>,
  options: {
    readonly secondChanged?: readonly string[];
    readonly only?: ReadonlySet<string>;
    /** Cases an apply does not repair. */
    readonly stay?: readonly string[];
    /** Breaks that exit 1, having done nothing. */
    readonly unrun?: readonly string[];
    /** Whether an inventory list fails while any case does. */
    readonly listFails?: boolean;
  } = {},
) {
  const ran: string[] = [];
  let failing: readonly string[] = [];
  let applies = 0;
  const tools: PuniInfraTestTools = {
    testVms: {
      up: (_, name) => ran.push(`up ${name}`),
      down: (name) => ran.push(`down ${name}`),
      names: () => [],
      runAsRoot: (_, script) => {
        ran.push(`root ${script}`);
        failing = [...failing, ...(breaks[script] ?? [])];
        if (options.unrun?.includes(script) === true) {
          failing = failing.filter((id) => !(breaks[script] ?? []).includes(id));
          return Promise.resolve({ exitCode: 1, lastError: 'no such file' });
        }
        return Promise.resolve({ exitCode: 0, lastError: '' });
      },
      fixtures: () => ({}) as never,
    },
    caseFile: () => file,
    readAnsibleFile: (path) => `# ${path}`,
    writeVars: () => ({ path: '/vars.json', vars: { listed: ['127.0.0.1:22'] } }),
    apply: () => {
      applies += 1;
      ran.push('apply');
      failing = failing.filter((id) => options.stay?.includes(id) === true);
      return Promise.resolve({
        changed: applies === 2 ? (options.secondChanged ?? []) : ['x'],
        changeId: 'id1',
        image: 'img',
      });
    },
    verify: () => {
      ran.push('verify');
      const said = verdict(failing);
      return Promise.resolve(
        options.listFails === true && failing.length > 0
          ? { ...said, inventory: [{ list: 'users' as const, passed: false, found: ['x'] }] }
          : said,
      );
    },
    runScript: (path, args) => {
      ran.push(`script ${path} ${args.join(' ')}`);
      return Promise.resolve({ exitCode: 0, lastLine: 'ok', log: '/log' });
    },
    progress: () => undefined,
  };
  const run = () =>
    testNodeType(tools, 'bast', {
      ...{ name: 't9bast1', port: 22_900, ansible: '/a', keep: false },
      only: options.only,
    });
  return { ran, run };
}

const roles = { one: ['bast.a'], two: ['bast.b'], three: ['bast.c'] };

const inventory = {
  listening: [],
  services: [],
  users: [],
  authorizedKeys: {},
  nftTables: [],
  packages: [],
};

describe('[p10] puni dash ops vm test of a type', () => {
  test('applies twice, verifies, fails each case by its break and repairs it, runs the scenarios, and removes the VM', async () => {
    const { ran, run } = harness(
      {
        cases: [caseOf('bast.a', { break: 'break a' }), caseOf('bast.b', { noBreak: 'why' })],
        roles,
        inventory,
        scenarios: [
          {
            path: 'tests/bast/jump.sh',
            leaf: '040.10',
            claim: 'c',
            args: ['{{ vm }}', '{{ listed[0] }}'],
          },
          {
            path: 'tests/bast/hand.sh',
            leaf: '040.10',
            claim: 'c',
            manual: 'kills the controller',
          },
        ],
        prepare: 'tests/bast/prepare.ts',
      },
      { 'break a': ['bast.a'] },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(true);
    expect(outcome.steps.map((step) => `${step.verdict} ${step.step}`)).toEqual([
      'passed prepare tests/bast/prepare.ts',
      'passed apply',
      'passed a second apply changes nothing',
      'passed verify: just right',
      'passed break bast.a: verify fails on it',
      'passed break bast.a: an apply repairs it',
      'passed scenario tests/bast/jump.sh',
      'not run scenario tests/bast/hand.sh',
    ]);
    expect(ran).toEqual([
      'up t9bast1',
      'script tests/bast/prepare.ts t9bast1',
      'apply',
      'apply',
      'verify',
      'root break a',
      'verify',
      'apply',
      'verify',
      'script tests/bast/jump.sh t9bast1 127.0.0.1:22',
      'down t9bast1',
    ]);
  });

  test('fails a break whose case still passes, and keeps the VM', async () => {
    const { run } = harness(
      { cases: [caseOf('bast.a', { break: 'break a' })], roles, inventory, scenarios: [] },
      { 'break a': ['bast.b'] },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(false);
    expect(outcome.kept).toBe(true);
    expect(outcome.steps.find((step) => step.verdict === 'failed')).toEqual({
      step: 'break bast.a: verify fails on it',
      verdict: 'failed',
      detail: 'bast.a still passes; bast.b fails',
    });
  });

  test('fails a break after which the verify play did not run, though every case then fails', async () => {
    const { run } = harness(
      { cases: [caseOf('bast.a', { break: 'break a' })], roles, inventory, scenarios: [] },
      { 'break a': ['bast.a', 'bast.b', 'unreached'] },
    );
    expect((await run()).steps.find((step) => step.verdict === 'failed')).toEqual({
      step: 'break bast.a: verify fails on it',
      verdict: 'failed',
      detail: 'the verify play failed: the node was not reached',
    });
  });

  test('fails when a second apply changes something, and stops there', async () => {
    const { ran, run } = harness(
      { cases: [caseOf('bast.a', { noBreak: 'why' })], roles, inventory, scenarios: [] },
      {},
      {
        secondChanged: ['base : Install packages'],
      },
    );
    const outcome = await run();
    expect(outcome.steps.at(-1)).toEqual({
      step: 'a second apply changes nothing',
      verdict: 'failed',
      detail: 'it changed base : Install packages',
    });
    expect(ran).not.toContain('verify');
  });
});

describe('[p10] breaks run in batches', () => {
  const twoBreaks = {
    cases: [caseOf('bast.a', { break: 'break a' }), caseOf('bast.b', { break: 'break b' })],
    roles,
    inventory,
    scenarios: [{ path: 'tests/bast/jump.sh', leaf: '040.10', claim: 'c', args: [] }],
  };

  test('one verify fails on exactly the batch, one apply repairs it, and each break keeps its steps', async () => {
    const { ran, run } = harness(twoBreaks, { 'break a': ['bast.a'], 'break b': ['bast.b'] });
    const outcome = await run();
    expect(outcome.passed).toBe(true);
    expect(ran.slice(4, -2)).toEqual(['root break a', 'root break b', 'verify', 'apply', 'verify']);
    expect(outcome.steps.slice(3, 7)).toEqual([
      {
        step: 'break bast.a: verify fails on it',
        verdict: 'passed',
        detail: 'in a batch with bast.b; verify failed on exactly them',
      },
      {
        step: 'break bast.a: an apply repairs it',
        verdict: 'passed',
        detail: 'one apply repaired the batch',
      },
      {
        step: 'break bast.b: verify fails on it',
        verdict: 'passed',
        detail: 'in a batch with bast.a; verify failed on exactly them',
      },
      {
        step: 'break bast.b: an apply repairs it',
        verdict: 'passed',
        detail: 'one apply repaired the batch',
      },
    ]);
  });

  test.each([
    [
      'fails a case outside the batch',
      { 'break a': ['bast.a', 'bast.c'], 'break b': ['bast.b'] },
      'bast.c failed too',
    ],
    ['leaves a case of the batch passing', { 'break a': ['bast.a'] }, 'bast.b still passed'],
  ])('a batch whose verify %s is repaired, then each break runs alone', async (_, breaks, why) => {
    const { ran, run } = harness(twoBreaks, breaks);
    const outcome = await run();
    const work = ran.filter((one) => /^(?:root break|verify|apply)/u.test(one)).slice(3);
    expect(work).toEqual([
      ...['root break a', 'root break b', 'verify', 'apply', 'verify'],
      ...['root break a', 'verify', 'apply', 'verify'],
      ...['root break b', 'verify', 'apply', 'verify'],
    ]);
    const note = `alone, after its batch fell back (${why})`;
    expect(outcome.steps.find((step) => step.step === 'break bast.a: verify fails on it')).toEqual({
      step: 'break bast.a: verify fails on it',
      verdict: 'passed',
      detail: `${note}; fails ${breaks['break a'].join(', ')}`,
    });
    expect(outcome.passed).toBe(why === 'bast.c failed too');
  });

  test('a break of a batch that does not run sends the batch back to one break at a time', async () => {
    const { ran, run } = harness(
      twoBreaks,
      { 'break a': ['bast.a'], 'break b': ['bast.b'] },
      { unrun: ['break b'] },
    );
    const outcome = await run();
    expect(ran.filter((one) => /^(?:root break|verify|apply)/u.test(one)).slice(3, 6)).toEqual([
      'root break a',
      'root break b',
      'apply',
    ]);
    expect(outcome.steps.find((step) => step.step === 'break bast.b: verify fails on it')).toEqual({
      step: 'break bast.b: verify fails on it',
      verdict: 'failed',
      detail:
        'alone, after its batch fell back (the break of bast.b did not run: exit 1: no such file); the break did not run: exit 1: no such file',
    });
  });

  test('a batch whose verify fails an inventory list as well is sent back to one break at a time', async () => {
    const { run } = harness(
      twoBreaks,
      { 'break a': ['bast.a'], 'break b': ['bast.b'] },
      { listFails: true },
    );
    const outcome = await run();
    expect(
      outcome.steps.find((step) => step.step === 'break bast.a: verify fails on it')?.detail,
    ).toBe('alone, after its batch fell back (inventory users failed too); fails bast.a');
  });

  test('a batch the apply cannot repair fails each break of it and ends the test', async () => {
    const { ran, run } = harness(
      twoBreaks,
      { 'break a': ['bast.a'], 'break b': ['bast.b'] },
      { stay: ['bast.b'] },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(false);
    expect(
      outcome.steps.filter((step) => step.verdict === 'failed').map((step) => step.step),
    ).toEqual(['break bast.a: an apply repairs it', 'break bast.b: an apply repairs it']);
    expect(ran.filter((one) => one.startsWith('script'))).toEqual([]);
  });
});

describe('[p10] a quick test', () => {
  test('runs only the breaks it is given, and no scenario', async () => {
    const { ran, run } = harness(
      {
        cases: [caseOf('bast.a', { break: 'break a' }), caseOf('bast.b', { break: 'break b' })],
        roles,
        inventory,
        scenarios: [{ path: 'tests/bast/jump.sh', leaf: '040.10', claim: 'c', args: [] }],
      },
      { 'break a': ['bast.a'], 'break b': ['bast.b'] },
      { only: new Set(['bast.b']) },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(true);
    expect(ran).not.toContain('root break a');
    expect(ran).toContain('root break b');
    expect(outcome.steps.at(-1)).toEqual({
      step: 'scenario tests/bast/jump.sh',
      verdict: 'not run',
      detail: 'a quick test runs no scenario',
    });
  });
});

describe('[p10] a scenario argument', () => {
  const values = { vm: 't9bast1', firstChangeId: 'c1', image: 'img:1', vars: { ports: ['a'] } };

  test('fills the VM, the first change, the image and the vars, and keeps plain text', () => {
    expect(
      scenarioArguments(
        ['{{ vm }}', '{{ first_change_id }}', '{{ controller_image }}', '{{ ports[0] }}', 'x'],
        values,
      ),
    ).toEqual(['t9bast1', 'c1', 'img:1', 'a', 'x']);
  });

  test.each(['{{ missing }}', '{{ ports[3] }}', '{{ vm[0] }}', '{{ ports }}'])(
    'refuses %s, which names no text the test has',
    (arg) => {
      expect(scenarioArguments([arg], values)).toEqual({
        problem: `${arg} names nothing the test has as text`,
      });
    },
  );
});

describe('[p10] what the test runs on a VM', () => {
  test('a break or a prepare script runs only on a test VM that is up', async () => {
    const host = createMemoryHost({});
    const ran: string[] = [];
    const testVms = createTestVms({
      processRunner: {
        run: (argv) => {
          ran.push(argv.join(' '));
          return { kind: 'unstarted', reason: 'not here' };
        },
        runAwaited: (argv) => {
          ran.push(argv.join(' '));
          return Promise.resolve({ kind: 'unstarted', reason: 'not here' });
        },
        runAttached: () => ({ kind: 'unstarted', reason: 'not here' }),
      },
      fileSystem: host.services.fileSystem(),
      ambientEnvironment: { variables: () => ({}) },
    });
    expect(
      await testVms.runAsRoot('m1plat1', 'true').then(
        () => 'ran',
        (error: unknown) => String(error),
      ),
    ).toContain('m1plat1 is not a test VM that puni dash ops vm up started');
    expect(ran).toEqual([]);
    const vm = join(testVms.directory(), 'vms', 't9bast1');
    host.services.fileSystem().makeDirectory(vm);
    host.services.fileSystem().write(join(vm, 'port'), '22900\n');
    await testVms.runAsRoot('t9bast1', 'true');
    expect(ran[0]).toContain('-o HostName=127.0.0.1 -o Port=22900');
    expect(ran[0]).toContain('-o ProxyJump=none -o ProxyCommand=none');
  });

  test('a type whose test file is missing fails loudly, naming it', () => {
    const host = createMemoryHost({});
    const records = createInfraTestRecords({
      processRunner: {} as never,
      fileSystem: host.services.fileSystem(),
      ambientEnvironment: { variables: () => ({}) },
      clock: host.services.clock(),
    });
    assert.throws(
      () => records.readAnsibleFile('/a', 'tests/bast/test-vars.json'),
      /\/a\/tests\/bast\/test-vars\.json is missing, and puni dash ops vm test reads it to test a node type/u,
    );
  });
});

describe('[p10] what a test refuses before it starts a VM', () => {
  test('a case with no break and no reason for none', async () => {
    const { ran, run } = harness(
      { cases: [caseOf('bast.a')], roles, inventory, scenarios: [] },
      {},
    );
    expect((await run()).steps).toEqual([
      {
        step: 'every case has a break or says why it has none',
        verdict: 'failed',
        detail: 'bast.a has neither break nor no_break',
      },
    ]);
    expect(ran).toEqual([]);
  });

  test('test vars naming a value no pattern of puni:NAME fills', () => {
    assert.throws(
      () => filledTestVars('t.json', JSON.stringify({ a: '${puni:vm_address2}' }), {}),
      /t\.json.*\$\{puni:vm_address2\}, which puni does not make/u,
    );
  });
});
