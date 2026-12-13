import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createAbsentCheckouts,
  createPerformingProviders,
  createRecordingTraceSender,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { runSpanIdsOf, workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import type {
  PuniAppliedMachine,
  PuniConvergeApproval,
  PuniConvergeNode,
} from '@puni-monorepo/shared-converge';
import { convergeWorkflow, type PuniConvergeSdk } from './converge';
import type { PuniConvergenceReceipt } from '@puni-monorepo/shared-records';

const track = closeAfterEach();
const receiptPath = 'bur/assessments/040-completed/2031-01-01-verified-node-convergence.md';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const testNode: PuniConvergeNode = {
  name: 't1bast1',
  type: 'bast',
  isTestMachine: true,
  puniManaged: false,
  ssh: 't1bast1',
  address: '127.0.0.1',
};

const machine: PuniAppliedMachine = {
  ...{ address: '127.0.0.1', port: 2204, user: 'ops' },
  ...{ knownHosts: ['ssh-ed25519 AAAA'], hostKey: 'k1' },
};

/** A real node puni manages, or not. */
const realNode = (type: string, managed: boolean): PuniConvergeNode => ({
  name: `m1${type}1`,
  type,
  isTestMachine: false,
  puniManaged: managed,
  ssh: `m1${type}1`,
  address: '192.0.2.1',
});

/** One OTLP span as the fake collector received it. */
interface SentSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly status: { readonly code: number; readonly message?: string };
}

/** What one apply or verify of the fake host does: the tasks it changes, or why it fails or throws. */
interface FakeApply {
  readonly changed: readonly string[];
  readonly failed?: string;
  readonly throws?: string;
}

/**
 * A fake host. `node` is what the inventory says now and `commit` where the repository is, and a
 * test may change either; `previews` are the digests each preview gives in turn (the last
 * repeats), and `applies` what each apply does. It keeps every play, with the traceparent and
 * the machine Ansible was told to expect, and every span sent; `failSends` names the steps whose
 * spans the collector refuses.
 */
function fakeHost(
  shape: {
    previews?: string[];
    applies?: FakeApply[];
    collector?: string;
    failSends?: string[];
    noMachine?: boolean;
    refuseFirstReceipt?: boolean;
  } = {},
) {
  const host = {
    node: testNode,
    commit: 'c1',
    plays: [] as string[],
    approvals: [] as (PuniConvergeApproval | undefined)[],
    spans: [] as SentSpan[],
    receipts: [] as PuniConvergenceReceipt[],
    pushes: 0,
  };
  const previews = [...(shape.previews ?? ['d1'])];
  const applies = [...(shape.applies ?? [{ changed: ['write the config'] }, { changed: [] }])];
  const next = <Value>(list: Value[]): Value => (list.length > 1 ? list.shift() : list[0]) as Value;
  let tick = 0;
  const puni: PuniConvergeSdk = {
    fileSystem: {
      readText: (path) => {
        throw new Error(`the test host holds no saved converge answer at ${path}`);
      },
    },
    receipt: {
      save: (record) => {
        host.receipts.push(record);
        return Promise.resolve({
          filed: { path: receiptPath },
          recordText: JSON.stringify(record),
          repository: {
            root: '/records',
            remote: 'origin',
            destination: 'records',
            branch: 'main',
          },
        });
      },
      check: () =>
        Promise.resolve({
          candidate: {
            outcome: 'filed',
            conflicts: [],
            predecessors: [],
            inputs: [],
            base: 'old',
            commit: 'new',
            run: 'converge',
            repository: {
              root: '/records',
              remote: 'origin',
              destination: 'records',
              branch: 'main',
            },
            record: { path: receiptPath, digest: 'receipt' },
          },
          checkSummary: 'checked',
          alsoFound: [],
        }),
      publish: () => {
        host.pushes += 1;
        if (shape.refuseFirstReceipt === true && host.pushes === 1)
          return Promise.reject(new Error('receipt push refused'));
        return Promise.resolve({
          published: {
            kind: 'published',
            branch: 'main',
            commit: 'new',
            checkout: 'kept',
            notes: [],
          },
          recordText: undefined,
        });
      },
    },
    converge: {
      collector: () =>
        shape.collector === undefined
          ? Promise.resolve('http://127.0.0.1:4318')
          : Promise.reject(new Error(shape.collector)),
      node: () => Promise.resolve(host.node),
      pin: () => Promise.resolve(host.commit),
      prepare: () => {
        host.plays.push('prepare');
        return Promise.resolve();
      },
      play: (_, run) => {
        host.plays.push(`${run.mode} ${run.commit} ${run.telemetry.traceparent ?? ''}`);
        if (run.mode === 'preview') {
          return Promise.resolve({
            changed: ['write the config'],
            recapChanged: 1,
            digest: next(previews),
            log: '/logs/preview.log',
            varsSha256: 'v1',
            isTestMachine: host.node.isTestMachine,
            machine: shape.noMachine === true ? (undefined as never) : machine,
          });
        }
        host.approvals.push(run.approval);
        const apply = next(applies);
        if (apply.throws !== undefined) return Promise.reject(new Error(apply.throws));
        return Promise.resolve({
          changed: apply.changed,
          recapChanged: apply.changed.length,
          digest: 'applied',
          log: '/logs/apply.log',
          varsSha256: 'v1',
          isTestMachine: host.node.isTestMachine,
          machine,
          applied: machine,
          ...(apply.failed === undefined ? {} : { failed: apply.failed }),
        });
      },
      send: (_, body) => {
        const sent = body as {
          resourceSpans: { scopeSpans: { spans: SentSpan[] }[] }[];
        };
        const spans = sent.resourceSpans[0]?.scopeSpans[0]?.spans ?? [];
        if (spans.some(({ name }) => (shape.failSends ?? []).includes(name.slice(9)))) {
          return Promise.reject(new Error('the collector is down'));
        }
        host.spans.push(...spans);
        return Promise.resolve();
      },
      now: () => new Date(Date.UTC(2031, 0, 1, 0, 0, tick++)),
    },
  };
  return { puni, host };
}

/**
 * The engine, whose host has a collector and keeps the spans the engine sends in `engineSpans`,
 * and a workspace a run starts in.
 */
function openEngine(node = 't1bast1') {
  const root = mkdtempSync(join(tmpdir(), 'puni-converge-'));
  roots.push(root);
  const traceSender = createRecordingTraceSender();
  const engine = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: createHostFileSystem,
        clock: () => ({ now: () => new Date(Date.UTC(2031, 0, 1)) }),
        runStores: createHostRunStores,
        timers: () => createManualTimers().timers,
        ids: () => createCountingIds(),
        ...createPerformingProviders({
          configuration: { telemetry: { endpoint: 'http://127.0.0.1:4318' } },
          traceSender,
        }),
        checkoutRegistry: createAbsentCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
  const envOf = (actor: 'person' | 'agent') =>
    testEnv(root, { actor: { kind: actor, id: 'test' } });
  const env = envOf('person');
  const engineSpans = () =>
    traceSender.sent.flatMap(({ body }) => {
      const sent = body as { resourceSpans: { scopeSpans: { spans: SentSpan[] }[] }[] };
      return sent.resourceSpans[0]?.scopeSpans[0]?.spans ?? [];
    });
  return {
    engineSpans,
    start: (puni: PuniConvergeSdk, actor: 'person' | 'agent' = 'person') =>
      engine.start(convergeWorkflow, puni, {
        inputs: { node, inventory: node.startsWith('t') ? 'test-vms' : 'records' },
        env: envOf(actor),
        state: 'run.sqlite',
      }),
    approve: (puni: PuniConvergeSdk, digest: string, given = false) =>
      engine.submit(convergeWorkflow, puni, env, {
        state: 'run.sqlite',
        task: 'approve',
        reply: given ? { digest, given } : { digest },
      }),
    next: (puni: PuniConvergeSdk, actor: 'person' | 'agent' = 'person') =>
      engine.next(convergeWorkflow, puni, envOf(actor), 'run.sqlite'),
  };
}

/** The plays of `host` that were applies or verifies. */
const appliesOf = (plays: readonly string[]) =>
  plays.filter((play) => play.startsWith('apply') || play.startsWith('verify'));

/** The approval a run `runId` gives its apply and verify plays of `node`, approved as `given`. */
const approvalOf = (
  runId: string,
  node: PuniConvergeNode,
  given = false,
): PuniConvergeApproval => ({
  ...{ runId, node: node.name, digest: 'd1', commit: 'c1', varsSha256: 'v1', machine, given },
  isTestMachine: node.isTestMachine,
});

describe('[p20] converge', () => {
  test('a test node is previewed, approved by its digest, applied, applied again, and checked', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    const paused = await run.start(puni);
    expect(paused).toMatchObject({
      status: 'needs_agent',
      tasks: [
        {
          task: 'approve',
          performer: 'person',
          input: { node: 't1bast1', wouldChange: ['write the config'], digest: 'd1' },
        },
      ],
    });
    expect(await run.approve(puni, 'd1')).toMatchObject({
      status: 'done',
      outputs: {
        commit: 'c1',
        approved: 'd1',
        approvedInAdvance: false,
        applied: { changed: ['write the config'], target: machine },
        verified: { changed: [], recapChanged: 0 },
        untraced: [],
      },
    });
    const { traceId } = runSpanIdsOf(paused.runId);
    const spanOf = (name: string) => host.spans.find((span) => span.name === name)?.spanId ?? '';
    const traceparentOf = (step: string) => `00-${traceId}-${spanOf(`converge ${step}`)}-01`;
    expect(host.plays).toEqual([
      'prepare',
      `preview c1 ${traceparentOf('preview')}`,
      `apply c1 ${traceparentOf('apply')}`,
      `verify c1 ${traceparentOf('verify')}`,
    ]);
    const approval = approvalOf(paused.runId, testNode);
    expect(host.approvals).toEqual([approval, approval]);
    const attemptOf = (step: string) =>
      run.engineSpans().find(({ name }) => name === `${step} #1`)?.spanId;
    const steps = ['prepare', 'preview', 'approve', 'apply', 'verify', 'check'];
    expect(
      host.spans.map(({ name, traceId: trace, parentSpanId, status }) => [
        name,
        trace === traceId,
        parentSpanId,
        status.code,
      ]),
    ).toEqual(steps.map((step) => [`converge ${step}`, true, attemptOf(step), 1]));
    expect(new Set(host.spans.map(({ spanId }) => spanId)).size).toBe(steps.length);
  });

  test('an approval naming another digest is refused, and nothing is applied', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    await run.start(puni);
    expect(await run.approve(puni, 'other')).toMatchObject({
      status: 'needs_agent',
      refused: {
        task: 'approve',
        reason: "the reply names the digest other, not the preview's d1",
      },
    });
    expect(appliesOf(host.plays)).toEqual([]);
    expect(host.receipts).toEqual([]);
    expect(host.pushes).toBe(0);
  });

  test.each<[string, PuniConvergeNode, string]>([
    [
      'a real node puni does not manage yet',
      realNode('bast', false),
      'm1bast1 is a real node puni does not manage yet',
    ],
    [
      'a test node whose alias does not point straight at a loopback address',
      { ...testNode, addressRefusal: 'the SSH alias t1bast1 goes through the jump host gate' },
      'the SSH alias t1bast1 goes through the jump host gate',
    ],
    [
      'an agentproxy node started by an agent',
      realNode('agentproxy', true),
      'm1agentproxy1 is an agentproxy node, which only the owner applies, and the caller is not a person (agent)',
    ],
  ])('refuses %s at prepare, before anything is played', async (_, node, reason) => {
    const { puni, host } = fakeHost();
    host.node = node;
    const run = openEngine(node.name);
    const refused = await run.start(puni, 'agent');
    expect(refused).toMatchObject({ status: 'failed', task: 'prepare' });
    expect(JSON.stringify(refused)).toContain(reason);
    expect(host.plays).toEqual([]);
  });

  test.each<[string, PuniConvergeNode, string]>([
    [
      'a real node whose puniManagedFrom is withdrawn',
      realNode('plat', false),
      'm1plat1 is a real node puni does not manage yet',
    ],
    [
      'a test node whose alias no longer points straight at a loopback address',
      { ...testNode, addressRefusal: 'the SSH alias t1bast1 goes through the jump host gate' },
      'the SSH alias t1bast1 goes through the jump host gate',
    ],
  ])(
    'refuses at apply %s after its run started, and again when resumed',
    async (_, node, reason) => {
      const { puni, host } = fakeHost();
      host.node = { ...node, puniManaged: true, addressRefusal: undefined };
      const run = openEngine(node.name);
      await run.start(puni);
      host.node = node;
      const refused = await run.approve(puni, 'd1');
      expect(refused).toMatchObject({ status: 'failed', task: 'apply' });
      expect(JSON.stringify(refused)).toContain(reason);
      const resumed = await run.next(puni);
      expect(resumed).toMatchObject({ status: 'failed', task: 'apply' });
      expect(JSON.stringify(resumed)).toContain(reason);
      expect(host.plays).toHaveLength(2);
      expect(host.spans.at(-1)).toMatchObject({ name: 'converge apply', status: { code: 2 } });
    },
  );

  test.each(['bast', 'plat', 'agent', 'agentproxy'])(
    'a managed real %s node is applied to the machine its preview reached',
    async (type) => {
      const { puni, host } = fakeHost();
      host.node = realNode(type, true);
      const run = openEngine(host.node.name);
      const paused = await run.start(puni);
      expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'done' });
      const approval = approvalOf(paused.runId, host.node);
      expect(host.approvals).toEqual([approval, approval]);
    },
  );

  test('an agentproxy node whose apply is resumed by an agent is refused, in each later attempt too', async () => {
    const { puni, host } = fakeHost();
    host.node = realNode('agentproxy', true);
    const run = openEngine(host.node.name);
    await run.start(puni);
    host.commit = 'c2';
    expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'failed', task: 'apply' });
    host.commit = 'c1';
    const reason =
      'm1agentproxy1 is an agentproxy node, which only the owner applies, and the caller is not a person (agent)';
    for (const attempt of [1, 2]) {
      const resumed = await run.next(puni, 'agent');
      expect([attempt, resumed]).toMatchObject([attempt, { status: 'failed', task: 'apply' }]);
      expect(JSON.stringify(resumed)).toContain(reason);
    }
    expect(appliesOf(host.plays)).toEqual([]);
    expect(await run.next(puni, 'person')).toMatchObject({ status: 'done' });
  });

  test('a preview that pinned no machine is never applied', async () => {
    const { puni, host } = fakeHost({ noMachine: true });
    host.node = realNode('bast', true);
    const run = openEngine(host.node.name);
    await run.start(puni);
    const refused = await run.approve(puni, 'd1');
    expect(refused).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(refused)).toContain(
      'the run holds no approved preview of a pinned machine to apply',
    );
    expect(appliesOf(host.plays)).toEqual([]);
  });

  test('an apply the host refuses fails apply, and verifies nothing', async () => {
    const { puni, host } = fakeHost({
      applies: [{ changed: [], throws: 'the preview changed since it was approved' }],
    });
    const run = openEngine();
    await run.start(puni);
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(answer)).toContain('the preview changed since it was approved');
    expect(appliesOf(host.plays)).toHaveLength(1);
    expect(host.receipts).toEqual([]);
    expect(host.pushes).toBe(0);
  });

  test('an approval given in advance is taken for a test VM, and carried to its plays', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    const paused = await run.start(puni);
    expect(await run.approve(puni, 'd1', true)).toMatchObject({
      status: 'done',
      outputs: { approvedInAdvance: true },
    });
    const approval = approvalOf(paused.runId, testNode, true);
    expect(host.approvals).toEqual([approval, approval]);
  });

  test.each<[string, PuniConvergeNode, PuniConvergeNode, string]>([
    [
      'a real node',
      realNode('bast', true),
      realNode('bast', true),
      'm1bast1 is not a test machine in the preview and now, so a person approves it',
    ],
    [
      'a test VM that is a managed real node by now',
      testNode,
      { ...realNode('bast', true), name: 't1bast1' },
      't1bast1 is not a test machine in the preview and now, so a person approves it',
    ],
    [
      'a test VM whose alias leads elsewhere by now',
      testNode,
      { ...testNode, address: '127.0.0.2' },
      't1bast1 now leads to 127.0.0.2, not the previewed machine',
    ],
    [
      'a test agentproxy VM',
      { ...testNode, name: 't1agentproxy1', type: 'agentproxy' },
      { ...testNode, name: 't1agentproxy1', type: 'agentproxy' },
      'an approval given in advance (--yes) is refused',
    ],
  ])('an approval given in advance is refused for %s', async (_, previewed, now, reason) => {
    const { puni, host } = fakeHost();
    host.node = previewed;
    const run = openEngine(previewed.name);
    await run.start(puni);
    host.node = now;
    const refused = await run.approve(puni, 'd1', true);
    expect(refused).toMatchObject({ status: 'needs_agent', refused: { task: 'approve' } });
    expect(JSON.stringify(refused)).toContain(reason);
    expect(appliesOf(host.plays)).toEqual([]);
  });

  test.each<
    [string, (host: ReturnType<typeof fakeHost>['host']) => void, 'person' | 'agent', string]
  >([
    [
      'by an agent',
      () => undefined,
      'agent',
      'm1agentproxy1 is an agentproxy node, which only the owner applies, and the caller is not a person (agent)',
    ],
    [
      'after its puniManagedFrom is withdrawn',
      (host) => {
        host.node = realNode('agentproxy', false);
      },
      'person',
      'm1agentproxy1 is a real node puni does not manage yet',
    ],
  ])('a verify resumed %s is refused, and verifies nothing', async (_, change, actor, reason) => {
    const { puni, host } = fakeHost({
      applies: [
        { changed: ['write'] },
        { changed: [], throws: 'the collector broke' },
        { changed: [] },
      ],
    });
    host.node = realNode('agentproxy', true);
    const run = openEngine(host.node.name);
    await run.start(puni);
    expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'failed', task: 'verify' });
    change(host);
    const resumed = await run.next(puni, actor);
    expect(resumed).toMatchObject({ status: 'failed', task: 'verify' });
    expect(JSON.stringify(resumed)).toContain(reason);
    expect(appliesOf(host.plays)).toHaveLength(2);
  });

  test('a repository that moved between the approval and the apply is refused, and nothing is applied', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    await run.start(puni);
    host.commit = 'c2';
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(answer)).toContain('the puni repository moved from c1 to c2');
    expect(appliesOf(host.plays)).toEqual([]);
  });

  test('a second apply that changes something fails check, and stays failed when resumed, with no third apply', async () => {
    const { puni, host } = fakeHost({
      applies: [
        { changed: ['write the config'] },
        { changed: ['restart the collector'] },
        { changed: [] },
      ],
    });
    const run = openEngine();
    await run.start(puni);
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'check' });
    expect(JSON.stringify(answer)).toContain(
      'the second apply changed 1 tasks, where it must change none: restart the collector',
    );
    const resumed = await run.next(puni);
    expect(resumed).toMatchObject({ status: 'failed', task: 'check' });
    expect(appliesOf(host.plays)).toHaveLength(2);
    expect(host.receipts).toEqual([]);
    expect(host.pushes).toBe(0);
  });

  test('resumes a rejected receipt push without repeating a verified apply', async () => {
    const { puni, host } = fakeHost({ refuseFirstReceipt: true });
    const run = openEngine();
    await run.start(puni);
    expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'failed', task: 'publish' });
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]).toMatchObject({
      schema: 'puni.assessment/5',
      node: 't1bast1',
      inventory: 'test-vms',
      revision: 'c1',
      changedTasks: 1,
      verificationChangedTasks: 0,
    });
    expect(JSON.stringify(host.receipts)).not.toContain(machine.address);
    expect(JSON.stringify(host.receipts)).not.toContain('write the config');
    expect(await run.next(puni)).toMatchObject({
      status: 'done',
      outputs: { filed: { path: receiptPath }, published: { commit: 'new' } },
    });
    expect(host.receipts).toHaveLength(1);
    expect(host.pushes).toBe(2);
    expect(appliesOf(host.plays)).toHaveLength(2);
  });

  test('a second apply that fails fails check, naming only why', async () => {
    const { puni } = fakeHost({
      applies: [{ changed: [] }, { changed: [], failed: 'the task "base : Install" failed' }],
    });
    const run = openEngine();
    await run.start(puni);
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({
      status: 'failed',
      task: 'check',
      reason: 'the second apply failed: the task "base : Install" failed',
    });
  });

  test('a span the collector refuses after an apply is noted, and never applies again', async () => {
    const { puni, host } = fakeHost({ failSends: ['apply'] });
    const run = openEngine();
    await run.start(puni);
    expect(await run.approve(puni, 'd1')).toMatchObject({
      status: 'done',
      outputs: { untraced: ['apply: the collector is down'] },
    });
    expect(appliesOf(host.plays)).toHaveLength(2);
  });

  test('a host with no collector fails the first step, naming why', async () => {
    const { puni, host } = fakeHost({ collector: 'the host has no telemetry.json' });
    const answer = await openEngine().start(puni);
    expect(answer).toMatchObject({ status: 'failed', task: 'prepare' });
    expect(JSON.stringify(answer)).toContain('the host has no telemetry.json');
    expect(host.plays).toEqual([]);
  });
});
