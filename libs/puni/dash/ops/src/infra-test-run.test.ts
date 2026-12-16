import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import type { PuniOpsVerifyOutcome } from './contract';
import { createInfraTestRecords } from './infra-test-records.resource';
import { type PuniInfraTestTools, testNodeType } from './infra-test-run';
import { scenarioArguments } from './infra-test-scenarios';
import { dropReach, keepReach, reachDelay, settleApt } from './infra-test-vm-scripts';
import { unusedHostMemory } from './host-memory.test-host';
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
 * next apply repairs them. What ran, in order, is kept: `apply` of every role, or `apply ROLES`.
 */
function harness(
  file: PuniCaseFile,
  breaks: Readonly<Record<string, readonly string[]>>,
  options: {
    readonly secondChanged?: readonly string[];
    /** What every apply after the second changes. */
    readonly laterChanged?: readonly string[];
    readonly only?: ReadonlySet<string>;
    /** Cases an apply does not repair. */
    readonly stay?: readonly string[];
    /** Breaks that exit 1, having done nothing. */
    readonly unrun?: readonly string[];
    /** Whether an inventory list fails while any case does. */
    readonly listFails?: boolean;
    /** A break that cuts SSH the first time it runs, till the VM's timer puts it back. */
    readonly cutsOnce?: string;
    /** An apply of only these roles fails, SSH and all fine. */
    readonly failsFor?: string;
  } = {},
) {
  const ran: string[] = [];
  let failing: readonly string[] = [];
  let applies = 0;
  let cut = false;
  let didCut = false;
  const named: Readonly<Record<string, string>> = {
    [keepReach]: 'keep reach',
    [dropReach]: 'drop reach',
    [settleApt]: 'settle apt',
  };
  const tools: PuniInfraTestTools = {
    testVms: {
      up: (_, name) => {
        ran.push(`up ${name}`);
        return Promise.resolve();
      },
      down: (name) => ran.push(`down ${name}`),
      names: () => [],
      runAsRoot: (_, script) => {
        ran.push(`root ${named[script] ?? script}`);
        if (cut) return Promise.resolve({ exitCode: 255, lastError: 'Connection refused' });
        failing = [...failing, ...(breaks[script] ?? [])];
        if (options.cutsOnce === script && !didCut) {
          cut = true;
          didCut = true;
        }
        if (options.unrun?.includes(script) === true) {
          failing = failing.filter((id) => !(breaks[script] ?? []).includes(id));
          return Promise.resolve({ exitCode: 1, lastError: 'no such file' });
        }
        return Promise.resolve({ exitCode: 0, lastError: '' });
      },
      fixtures: () => ({}) as never,
    },
    caseFile: () => file,
    prepare: (path, name) => {
      ran.push(`script ${path} ${name}`);
      return Promise.resolve({ exitCode: 0, lastError: '' });
    },
    writeVars: () => ({ path: '/vars.json', vars: { listed: ['127.0.0.1:22'] } }),
    apply: (_, __, only) => {
      applies += 1;
      ran.push(only === undefined ? 'apply' : `apply ${only.join(',')}`);
      if (cut || (only !== undefined && only.join(',') === options.failsFor)) {
        return Promise.resolve({
          changed: [],
          failed: 'the node was not reached',
          changeId: 'id1',
          image: 'img',
        });
      }
      failing = failing.filter((id) => options.stay?.includes(id) === true);
      return Promise.resolve({
        changed:
          applies === 1
            ? ['x']
            : applies === 2
              ? (options.secondChanged ?? [])
              : (options.laterChanged ?? []),
        changeId: 'id1',
        image: 'img',
      });
    },
    verify: () => {
      ran.push('verify');
      return Promise.resolve(verdict(failing));
    },
    probe: () => {
      ran.push('probe');
      const said = verdict(cut ? [...failing, 'unreached'] : failing);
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
    pause: (seconds) => {
      ran.push(`pause ${String(seconds)}`);
      cut = false;
      return Promise.resolve();
    },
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
      'passed break bast.a: verify (probes only) fails on it',
      'passed break bast.a: an apply of its roles repairs it, by verify (probes only)',
      'passed after the breaks, a full apply changes nothing',
      'passed after the breaks, verify: just right',
      'passed scenario tests/bast/jump.sh',
      'not run scenario tests/bast/hand.sh',
    ]);
    expect(ran).toEqual([
      'up t9bast1',
      'script tests/bast/prepare.ts t9bast1',
      'root settle apt',
      'apply',
      'apply',
      'verify',
      'root break a',
      'probe',
      'apply one',
      'probe',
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
      step: 'break bast.a: verify (probes only) fails on it',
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
      step: 'break bast.a: verify (probes only) fails on it',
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
    expect(ran.slice(5, -2)).toEqual([
      ...['root keep reach', 'root break a', 'root break b', 'probe', 'apply one,two', 'probe'],
      ...['root drop reach', 'apply', 'verify'],
    ]);
    const repaired = 'applied one, two once for the batch';
    expect(outcome.steps.slice(3, 9)).toEqual([
      {
        step: 'break bast.a: verify (probes only) fails on it',
        verdict: 'passed',
        detail: 'in a batch with bast.b; verify failed on them',
      },
      {
        step: 'break bast.a: an apply of its roles repairs it, by verify (probes only)',
        verdict: 'passed',
        detail: repaired,
      },
      {
        step: 'break bast.b: verify (probes only) fails on it',
        verdict: 'passed',
        detail: 'in a batch with bast.a; verify failed on them',
      },
      {
        step: 'break bast.b: an apply of its roles repairs it, by verify (probes only)',
        verdict: 'passed',
        detail: repaired,
      },
      { step: 'after the breaks, a full apply changes nothing', verdict: 'passed' },
      { step: 'after the breaks, verify: just right', verdict: 'passed' },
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
    const work = ran.filter((one) => /^(?:root break|probe|apply)/u.test(one)).slice(2);
    expect(work).toEqual([
      ...['root break a', 'root break b', 'probe', 'apply one,two', 'probe'],
      ...['root break a', 'probe', 'apply one', 'probe'],
      ...['root break b', 'probe', 'apply two', 'probe'],
      'apply',
    ]);
    const note = `alone, after its batch fell back (${why})`;
    const step = 'break bast.a: verify (probes only) fails on it';
    expect(outcome.steps.find((one) => one.step === step)).toEqual({
      step,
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
    expect(ran.filter((one) => /^(?:root break|probe|apply)/u.test(one)).slice(2, 5)).toEqual([
      'root break a',
      'root break b',
      'apply one,two',
    ]);
    const step = 'break bast.b: verify (probes only) fails on it';
    expect(outcome.steps.find((one) => one.step === step)).toEqual({
      step,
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
      outcome.steps.find((step) => step.step === 'break bast.a: verify (probes only) fails on it')
        ?.detail,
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
    ).toEqual([
      'break bast.a: an apply of its roles repairs it, by verify (probes only)',
      'break bast.b: an apply of its roles repairs it, by verify (probes only)',
    ]);
    expect(ran.filter((one) => one.startsWith('script'))).toEqual([]);
  });

  test("a batch whose break cut SSH waits for the VM's timer to put it back, applies every role, then runs one break at a time", async () => {
    const { ran, run } = harness(
      twoBreaks,
      { 'break a': ['bast.a'], 'break b': ['bast.b'] },
      { cutsOnce: 'break b' },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(true);
    expect(ran.slice(5, 16)).toEqual([
      ...['root keep reach', 'root break a', 'root break b', 'probe', 'apply one,two'],
      ...['root true', `pause ${String(reachDelay)}`, 'root true', 'apply', 'probe'],
      'root drop reach',
    ]);
    const step = 'break bast.b: verify (probes only) fails on it';
    expect(outcome.steps.find((one) => one.step === step)?.detail).toBe(
      'alone, after its batch fell back (the verify play failed: the node was not reached); fails bast.b',
    );
  });

  test('a batch whose own roles do not repair it fails, with SSH fine, and no full apply forgives it', async () => {
    const { ran, run } = harness(
      twoBreaks,
      { 'break a': ['bast.a', 'bast.c'], 'break b': ['bast.b'] },
      { failsFor: 'one,two' },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(false);
    expect(ran.slice(9, 11)).toEqual(['apply one,two', 'root true']);
    expect(ran).not.toContain('pause 900');
    expect(outcome.steps.at(-1)?.step).toBe(
      'batch bast.a, bast.b: an apply of its roles repairs it, by verify (probes only)',
    );
  });

  test("a case outside the batch may fail too when a mate's break names what it probes", async () => {
    const shared = {
      ...twoBreaks,
      cases: [
        caseOf('bast.a', { break: 'rm /x/bast.c' }),
        caseOf('bast.b', { break: 'break b' }),
        caseOf('bast.c', { break: 'chmod 0600 /x/bast.c' }),
      ],
    };
    const { run } = harness(shared, {
      'rm /x/bast.c': ['bast.a', 'bast.c'],
      'break b': ['bast.b'],
      'chmod 0600 /x/bast.c': ['bast.c'],
    });
    const outcome = await run();
    expect(
      outcome.steps.find((one) => one.step === 'break bast.a: verify (probes only) fails on it'),
    ).toEqual({
      step: 'break bast.a: verify (probes only) fails on it',
      verdict: 'passed',
      detail: 'in a batch with bast.b; verify failed on them, and on bast.c, which they name',
    });
  });

  test('a full apply after the breaks that changes something fails the test', async () => {
    const { run } = harness(
      { cases: [caseOf('bast.a', { break: 'break a' })], roles, inventory, scenarios: [] },
      { 'break a': ['bast.a'] },
      { laterChanged: ['k3s_server : Install k3s'] },
    );
    const outcome = await run();
    expect(outcome.passed).toBe(false);
    expect(outcome.steps.at(-1)).toEqual({
      step: 'after the breaks, a full apply changes nothing',
      verdict: 'failed',
      detail: 'it changed k3s_server : Install k3s',
    });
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
      hostMemory: unusedHostMemory,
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
      timers: { every: () => ({}) as never, after: () => ({}) as never },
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

describe('[p10] what a test says about the VM itself', () => {
  const lone = {
    cases: [caseOf('bast.a', { break: 'break a' }), caseOf('bast.c', { noBreak: 'why' })],
    roles,
    inventory,
    scenarios: [],
  };

  test('the test waits for no apt run to hold dpkg before the first apply, and ends if one still does', async () => {
    const { ran, run } = harness(lone, { 'break a': ['bast.a'] }, { unrun: [settleApt] });
    const outcome = await run();
    expect(outcome.passed).toBe(false);
    expect(outcome.steps.map((step) => step.step)).toEqual([
      'no apt run holds dpkg when the test starts',
    ]);
    expect(ran).not.toContain('apply');
  });

  test('a repair that fails names the cases that failed after the break though it names none of them', async () => {
    const { run } = harness(lone, { 'break a': ['bast.a', 'bast.c'] }, { stay: ['bast.c'] });
    const outcome = await run();
    expect(
      outcome.steps.find(
        (step) =>
          step.step === 'break bast.a: an apply of its roles repairs it, by verify (probes only)',
      )?.detail,
    ).toBe(
      'applied one; bast.c fails; failing already after the break, though it names none of them: bast.c',
    );
  });
});
