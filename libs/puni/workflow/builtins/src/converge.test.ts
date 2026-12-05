import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeAfterEach,
  hostFileSystem,
  hostRunStores,
  manualTimers,
  noCheckouts,
  performingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { type AppliedTarget, converge, type ConvergeNode, type ConvergeSdk } from './converge';
import { convergeIdsOf, otlpTraceBody } from './converge-trace';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const testNode: ConvergeNode = {
  name: 't1bast1',
  type: 'bast',
  test: true,
  ssh: 't1bast1',
  address: '127.0.0.1',
};

const machine: AppliedTarget = { address: '127.0.0.1', port: 2204, user: 'ops', hostKey: 'k1' };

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
  } = {},
) {
  const host = {
    node: testNode,
    commit: 'c1',
    plays: [] as string[],
    expected: [] as (AppliedTarget | undefined)[],
    spans: [] as SentSpan[],
  };
  const previews = [...(shape.previews ?? ['d1'])];
  const applies = [...(shape.applies ?? [{ changed: ['write the config'] }, { changed: [] }])];
  const next = <Value>(list: Value[]): Value => (list.length > 1 ? list.shift() : list[0]) as Value;
  let tick = 0;
  const puni: ConvergeSdk = {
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

/** The engine, and a workspace a run starts in. */
function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'puni-converge-'));
  roots.push(root);
  const engine = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: hostFileSystem,
        clock: () => ({ now: () => new Date(Date.UTC(2031, 0, 1)) }),
        runStores: hostRunStores,
        timers: () => manualTimers().timers,
        ...performingProviders(),
        checkoutRegistry: noCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
  const env = testEnv(root);
  return {
    start: (puni: ConvergeSdk) =>
      engine.start(converge, puni, {
        inputs: { node: 't1bast1', inventory: 'test-vms' },
        env,
        state: 'run.sqlite',
      }),
    approve: (puni: ConvergeSdk, digest: string) =>
      engine.submit(converge, puni, env, {
        state: 'run.sqlite',
        task: 'approve',
        reply: { digest },
      }),
    next: (puni: ConvergeSdk) => engine.next(converge, puni, env, 'run.sqlite'),
  };
}

/** How many plays of `host` were applies. */
const appliesOf = (plays: readonly string[]) => plays.filter((play) => play.startsWith('apply'));

describe('converge', () => {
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
    const ids = convergeIdsOf(paused.runId);
    expect(host.plays).toEqual([
      'prepare',
      `preview c1 ${ids.stepTraceparent('preview')}`,
      `preview c1 ${ids.stepTraceparent('apply')}`,
      `apply c1 ${ids.stepTraceparent('apply')}`,
      `apply c1 ${ids.stepTraceparent('verify')}`,
    ]);
    expect(host.expected).toEqual([undefined, machine]);
    expect(
      host.spans.map(({ name, traceId, spanId, parentSpanId, status }) => [
        name,
        traceId === ids.traceId,
        spanId,
        parentSpanId,
        status.code,
      ]),
    ).toEqual([
      ...['prepare', 'preview', 'approve', 'apply', 'verify', 'check'].map((step) => [
        `converge ${step}`,
        true,
        ids.stepSpanId(step),
        ids.runSpanId,
        1,
      ]),
      ['converge t1bast1', true, ids.runSpanId, undefined, 1],
    ]);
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

  test.each<[string, Partial<ConvergeNode>, string]>([
    [
      'a node that is not a test machine',
      { test: false },
      't1bast1 is not a test machine (its inventory does not say test: true)',
    ],
    [
      'a test node whose alias does not point straight at a loopback address',
      { addressRefusal: 'the SSH alias t1bast1 goes through the jump host gate' },
      'the SSH alias t1bast1 goes through the jump host gate',
    ],
  ])('refuses at apply %s, started directly, and again when resumed', async (_, change, reason) => {
    const { puni, host } = fakeHost();
    host.node = { ...testNode, ...change };
    const run = openEngine();
    await run.start(puni);
    const refused = await run.approve(puni, 'd1');
    expect(refused).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(refused)).toContain(reason);
    const resumed = await run.next(puni);
    expect(resumed).toMatchObject({ status: 'failed', task: 'apply' });
    expect(JSON.stringify(resumed)).toContain(reason);
    expect(host.plays).toHaveLength(2);
    expect(host.spans.at(-1)).toMatchObject({ name: 'converge t1bast1', status: { code: 2 } });
  });

  test('a node that stops being a test machine after its run started is refused at apply', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    await run.start(puni);
    host.node = { ...testNode, test: false };
    expect(await run.approve(puni, 'd1')).toMatchObject({ status: 'failed', task: 'apply' });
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

describe('the spans converge sends', () => {
  test('are OTLP/HTTP JSON: hex ids, times in nanoseconds, a parent, and a status', () => {
    const ids = convergeIdsOf('run-1');
    expect(ids.traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(ids.runSpanId).toMatch(/^[0-9a-f]{16}$/u);
    expect(ids.stepTraceparent('apply')).toBe(`00-${ids.traceId}-${ids.stepSpanId('apply')}-01`);
    expect(convergeIdsOf('run-2').traceId).not.toBe(ids.traceId);
    expect(
      otlpTraceBody([
        {
          name: 'converge apply',
          traceId: ids.traceId,
          spanId: ids.stepSpanId('apply'),
          parentSpanId: ids.runSpanId,
          start: new Date(Date.UTC(2031, 0, 1)),
          end: new Date(Date.UTC(2031, 0, 1, 0, 0, 1)),
          error: 'refused',
          attributes: { 'puni.step': 'apply' },
        },
      ]),
    ).toEqual({
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'puni-converge' } }],
          },
          scopeSpans: [
            {
              scope: { name: 'puni-converge' },
              spans: [
                {
                  traceId: ids.traceId,
                  spanId: ids.stepSpanId('apply'),
                  parentSpanId: ids.runSpanId,
                  name: 'converge apply',
                  kind: 1,
                  startTimeUnixNano: '1924992000000000000',
                  endTimeUnixNano: '1924992001000000000',
                  attributes: [{ key: 'puni.step', value: { stringValue: 'apply' } }],
                  status: { code: 2, message: 'refused' },
                },
              ],
            },
          ],
        },
      ],
    });
  });
});
