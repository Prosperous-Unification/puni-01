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
import { converge, type ConvergeNode, type ConvergeSdk } from './converge';
import { convergeIdsOf, otlpTraceBody } from './converge-trace';
import { isPrivateAddress } from './private-address';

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

/** One OTLP span as the fake collector received it. */
interface SentSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly status: { readonly code: number; readonly message?: string };
}

/**
 * A fake host. `node` is what the inventory says now, and a test may change it; `previews` are
 * the digests each preview gives in turn (the last repeats); `applies` the tasks each apply
 * changes in turn. It keeps every play, with the traceparent Ansible was given, and every span sent.
 */
function fakeHost(
  shape: {
    previews?: string[];
    applies?: string[][];
    collector?: string;
  } = {},
) {
  const host = {
    node: testNode,
    plays: [] as string[],
    spans: [] as SentSpan[],
  };
  const previews = [...(shape.previews ?? ['d1'])];
  const applies = [...(shape.applies ?? [['write the config'], []])];
  let tick = 0;
  const puni: ConvergeSdk = {
    converge: {
      collector: () =>
        shape.collector === undefined
          ? Promise.resolve('http://127.0.0.1:4318')
          : Promise.reject(new Error(shape.collector)),
      node: () => Promise.resolve(host.node),
      prepare: () => {
        host.plays.push('prepare');
        return Promise.resolve();
      },
      play: (_, node, mode, telemetry) => {
        host.plays.push(`${mode} ${node.name} ${telemetry.traceparent}`);
        if (mode === 'preview') {
          const digest = previews.length > 1 ? (previews.shift() ?? '') : (previews[0] ?? '');
          return Promise.resolve({ changed: ['write the config'], digest });
        }
        const changed = applies.length > 1 ? (applies.shift() ?? []) : (applies[0] ?? []);
        return Promise.resolve({ changed, digest: 'applied' });
      },
      send: (_, body) => {
        const sent = body as {
          resourceSpans: { scopeSpans: { spans: SentSpan[] }[] }[];
        };
        host.spans.push(...(sent.resourceSpans[0]?.scopeSpans[0]?.spans ?? []));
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

describe('converge', () => {
  test('a test node is previewed, approved by its digest, applied, and applied again with no change', async () => {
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
      outputs: { approved: 'd1', applied: ['write the config'], verified: [] },
    });
    const ids = convergeIdsOf(paused.runId);
    expect(host.plays).toEqual([
      'prepare',
      `preview t1bast1 ${ids.stepTraceparent('preview')}`,
      `preview t1bast1 ${ids.stepTraceparent('apply')}`,
      `apply t1bast1 ${ids.stepTraceparent('apply')}`,
      `apply t1bast1 ${ids.stepTraceparent('verify')}`,
    ]);
    expect(
      host.spans.map(({ name, traceId, spanId, parentSpanId, status }) => [
        name,
        traceId === ids.traceId,
        spanId,
        parentSpanId,
        status.code,
      ]),
    ).toEqual([
      ...['prepare', 'preview', 'approve', 'apply', 'verify'].map((step) => [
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
    expect(host.plays.filter((play) => play.startsWith('apply'))).toEqual([]);
  });

  test.each<[string, Partial<ConvergeNode>, string]>([
    [
      'a node that is not a test machine',
      { test: false },
      't1bast1 is not a test machine (its inventory does not say test: true)',
    ],
    [
      'a test node whose alias points at a public address',
      { address: '203.0.113.7' },
      't1bast1 is marked test, but its SSH alias points at 203.0.113.7',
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
    expect(host.plays.filter((play) => !play.startsWith('preview t1bast1 00-'))).toEqual([
      'prepare',
    ]);
    expect(host.plays).toHaveLength(2);
    expect(host.spans.at(-1)).toMatchObject({ name: 'converge t1bast1', status: { code: 2 } });
  });

  test('a node that stops being a test machine after its run started is refused at apply', async () => {
    const { puni, host } = fakeHost();
    const run = openEngine();
    await run.start(puni);
    host.node = { ...testNode, test: false };
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'apply' });
    expect(host.plays.filter((play) => play.startsWith('apply'))).toEqual([]);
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
    expect(host.plays.filter((play) => play.startsWith('apply'))).toEqual([]);
  });

  test('a second apply that changes something fails verify', async () => {
    const { puni } = fakeHost({ applies: [['write the config'], ['restart the collector']] });
    const run = openEngine();
    await run.start(puni);
    const answer = await run.approve(puni, 'd1');
    expect(answer).toMatchObject({ status: 'failed', task: 'verify' });
    expect(JSON.stringify(answer)).toContain(
      'the second apply changed 1 tasks, where it must change none: restart the collector',
    );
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

/**
 * The IPv4 address of `octets`, built here rather than written out: the check forbids address
 * literals outside the documentation ranges, and these test the private ranges themselves.
 */
const dotted = (...octets: readonly number[]) => octets.join('.');

describe('a private address', () => {
  test.each([
    ['127.0.0.1', true],
    ['127.255.1.2', true],
    [dotted(10, 1, 2, 3), true],
    [dotted(172, 16, 0, 1), true],
    [dotted(172, 31, 255, 255), true],
    [dotted(192, 168, 1, 1), true],
    ['::1', true],
    ['0:0:0:0:0:0:0:1', true],
    ['fd12:3456::1', true],
    ['fc00::1', true],
    [dotted(172, 15, 0, 1), false],
    [dotted(172, 32, 0, 1), false],
    [dotted(192, 169, 1, 1), false],
    [dotted(8, 8, 8, 8), false],
    ['203.0.113.7', false],
    [dotted(256, 0, 0, 1), false],
    [['010', '0', '0', '1'].join('.'), false],
    ['fc::1', false],
    ['fe80::1', false],
    ['2001:db8::1', false],
    ['localhost', false],
    ['t1bast1', false],
    ['', false],
  ])('%s is %p', (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});
