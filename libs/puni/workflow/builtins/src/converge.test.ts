import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createManualTimers,
  createAbsentCheckouts,
  createPerformingProviders,
  createRecordingTraceSender,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { runSpanIdsOf, workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import type { PuniAppliedMachine, PuniConvergeNode } from '@puni-monorepo/shared-converge';
import { convergeWorkflow, type PuniConvergeSdk } from './converge';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const testNode: PuniConvergeNode = {
  name: 't1bast1',
  type: 'bast',
  isTestMachine: true,
  released: false,
  ssh: 't1bast1',
  address: '127.0.0.1',
};

const machine: PuniAppliedMachine = {
  address: '127.0.0.1',
  port: 2204,
  user: 'ops',
  hostKey: 'k1',
};

/** A real node the inventory releases, or not. */
const realNode = (type: string, released: boolean): PuniConvergeNode => ({
  name: `m1${type}1`,
  type,
  isTestMachine: false,
  released,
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

/** What one apply of the fake host does: the tasks it changes, or why it fails. */
interface FakeApply {
  readonly changed: readonly string[];
  readonly failed?: string;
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
    unpinned?: string;
  } = {},
) {
  const host = {
    node: testNode,
    commit: 'c1',
    plays: [] as string[],
    expected: [] as (PuniAppliedMachine | undefined)[],
    spans: [] as SentSpan[],
  };
  const previews = [...(shape.previews ?? ['d1'])];
  const applies = [...(shape.applies ?? [{ changed: ['write the config'] }, { changed: [] }])];
  const next = <Value>(list: Value[]): Value => (list.length > 1 ? list.shift() : list[0]) as Value;
  let tick = 0;
  const puni: PuniConvergeSdk = {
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
            ...(shape.unpinned === undefined ? { machine } : { unpinned: shape.unpinned }),
          });
        }
        host.expected.push(run.expected);
        const apply = next(applies);
        return Promise.resolve({
          changed: apply.changed,
          recapChanged: apply.changed.length,
          digest: 'applied',
          log: '/logs/apply.log',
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
    approve: (puni: PuniConvergeSdk, digest: string) =>
      engine.submit(convergeWorkflow, puni, env, {
        state: 'run.sqlite',
        task: 'approve',
        reply: { digest },
      }),
    next: (puni: PuniConvergeSdk, actor: 'person' | 'agent' = 'person') =>
      engine.next(convergeWorkflow, puni, envOf(actor), 'run.sqlite'),
  };
}

/** How many plays of `host` were applies. */
const appliesOf = (plays: readonly string[]) => plays.filter((play) => play.startsWith('apply'));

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
      `preview c1 ${traceparentOf('apply')}`,
      `apply c1 ${traceparentOf('apply')}`,
      `apply c1 ${traceparentOf('verify')}`,
    ]);
    expect(host.expected).toEqual([machine, machine]);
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
  });

  test.each<[string, PuniConvergeNode, string]>([
    [
      'a real node whose live apply is not released',
      realNode('bast', false),
      'm1bast1 is a real node whose live apply is not released',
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
      'a real node whose release is withdrawn',
      realNode('plat', false),
      'm1plat1 is a real node whose live apply is not released',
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
      host.node = { ...node, released: true, addressRefusal: undefined };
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
    'a released real %s node is applied to the machine its preview reached',
    async (type) => {
      const { puni, host } = fakeHost();
      host.node = realNode(type, true);
      const run = openEngine(host.node.name);
      await run.start(puni);
      expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'done' });
      expect(host.expected).toEqual([machine, machine]);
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
    const { puni, host } = fakeHost({ unpinned: 'your known hosts hold no host key for m1bast1' });
    host.node = realNode('bast', true);
    const run = openEngine(host.node.name);
    await run.start(puni);
    const refused = await run.approve(puni, 'd1');
    expect(refused).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(refused)).toContain(
      'the preview pinned no machine, so nothing it showed can be applied: your known hosts hold no host key for m1bast1',
    );
    expect(appliesOf(host.plays)).toEqual([]);
  });

  test('a preview whose digest changed since it was approved is refused, and nothing is applied', async () => {
    const { puni, host } = fakeHost({ previews: ['d1', 'd2'] });
    const run = openEngine();
    await run.start(puni);
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(answer)).toContain(
      'the preview changed since it was approved: approved d1, now d2',
    );
    expect(appliesOf(host.plays)).toEqual([]);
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
      outputs: { untraced: ['apply'] },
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
