import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  createRecordingTraceSender,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { PuniRegistryMissing } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAdapterRoundRequest,
  PuniProfileName,
} from './agent-port';
import type { PuniRunStepProgress, PuniTraceSender } from './contract';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createAgentTask, puniChannels } from './graph-tasks';
import { runSpanIdsOf, stepSpanIds } from './run-spans';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  text: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
  verdict: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;
const textReply = type({ text: 'string' });

/**
 * Two tasks: `draft`, which an agent performs, then `approve`, which a person answers, so a run
 * with a profile takes two steps: the first performs `draft` and hands `approve` out, the second
 * takes the person's reply.
 */
const drafting: PuniGraphWorkflow<object> = {
  name: 'drafting',
  description: 'Draft a text and have a person approve it.',
  inputs: {},
  build: () =>
    new StateGraph(State)
      .addNode(
        ...createAgentTask<Shape, Update, typeof textReply>('draft', {
          instructions: 'Write a secret recipe.',
          input: () => ({ topic: 'tea' }),
          reply: {
            schema: textReply,
            judge: (reply) => Promise.resolve({ kind: 'accepted', update: { text: reply.text } }),
          },
          then: 'approve',
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update, typeof textReply>('approve', {
          performer: 'person',
          instructions: 'Approve the draft.',
          input: ({ text }) => ({ text }),
          reply: {
            schema: textReply,
            judge: (reply) =>
              Promise.resolve({ kind: 'accepted', update: { verdict: reply.text } }),
          },
          then: END,
        }),
      )
      .addEdge(START, 'draft'),
};

/** An agent that replies `green tea` to every round, keeping each round it was given. */
function replyingAgent() {
  const rounds: PuniAdapterRoundRequest[] = [];
  const adapter: PuniAgentAdapter = {
    strategy: 'cli',
    agent: 'fake',
    continuation: 'chosenId',
    readSpec: (value) => ({ value: value as { strategy: string; agent: string } }),
    readModel: () => ({ value: { model: 'm-1' } }),
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => [],
    observeLogin: () =>
      Promise.resolve({ kind: 'observed', login: { billing: 'metered', method: 'api-key' } }),
    performRound(round) {
      rounds.push(round);
      return Promise.resolve({
        kind: 'replied',
        reply: { text: 'green tea' },
        receipt: { model: 'm-1', login: { billing: 'metered', method: 'api-key' } },
      });
    },
  };
  const entry: PuniAgentAdapterEntry = {
    strategy: 'cli',
    agent: 'fake',
    load: () => Promise.resolve(adapter),
  };
  return { entry, rounds };
}

const profiles = {
  profiles: { writer: { agent: { strategy: 'cli', agent: 'fake' }, model: { model: 'm-1' } } },
};
const choice = { profileChoice: { profile: 'writer' as PuniProfileName, byHint: {} } };
const collector = 'http://127.0.0.1:4318';

/**
 * An engine over a new workspace whose host has the profile `writer`, sends spans through
 * `traceSender`, and has a `telemetry.json` naming {@link collector} unless `telemetry` is false.
 * Each call to `engine()` makes a new engine over the same store, as another process would.
 */
/** A run continued from a copy of its workspace asks where both file records: neither is in a system. */
const outsideAnySystem = {
  locate: (cwd: string): never => {
    throw new PuniRegistryMissing({ details: { rule: 'repository.root', path: '.', cwd } });
  },
  resolve: (): never => {
    throw new PuniRegistryMissing({
      details: { rule: 'repository.root', path: '.', cwd: 'the test' },
    });
  },
};

function open(traceSender: PuniTraceSender, telemetry = true) {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-spans-'));
  directories.push(root);
  const agent = replyingAgent();
  let minute = 0;
  const engine = () =>
    createGraphWorkflowEngine({
      runStores: createHostRunStores(),
      clock: { now: () => new Date(Date.UTC(2031, 0, 1, 0, minute++)) },
      timers: createManualTimers().timers,
      ids: createCountingIds(),
      ...createPerformingHost({
        configuration: { profiles, ...(telemetry ? { telemetry: { endpoint: collector } } : {}) },
        agentAdapters: [agent.entry],
        traceSender,
      }),
      checkoutRegistry: outsideAnySystem,
    });
  return { engine, env: testEnv(root), agent };
}

/** One span as a body sent to the collector holds it, with its attributes as a plain object. */
interface SentSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: number;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly status: { readonly code: number; readonly message?: string };
  readonly attributes: Readonly<Record<string, string>>;
}

/** The spans of each body `sender` sent, in the order sent, with the service each named. */
function bodiesOf(sender: ReturnType<typeof createRecordingTraceSender>) {
  return sender.sent.map(({ endpoint, body }) => {
    const [resource] = (body as { resourceSpans: unknown[] }).resourceSpans as {
      resource: { attributes: { key: string; value: { stringValue: string } }[] };
      scopeSpans: { spans: (Omit<SentSpan, 'attributes'> & { attributes: unknown[] })[] }[];
    }[];
    const spans = (resource?.scopeSpans[0]?.spans ?? []).map((span) => ({
      ...span,
      attributes: Object.fromEntries(
        (span.attributes as { key: string; value: { stringValue: string } }[]).map(
          ({ key, value }) => [key, value.stringValue],
        ),
      ),
    }));
    return { endpoint, service: resource?.resource.attributes, spans };
  });
}

/** Runs `drafting` through both its steps, each by a new engine, and answers the run's id. */
async function runBothSteps(context: ReturnType<typeof open>): Promise<string> {
  const { engine, env } = context;
  const first = await engine().start(
    drafting,
    {},
    { inputs: {}, env, state: 'run.sqlite', ...choice },
  );
  expect(first.status).toBe('needs_agent');
  const second = await engine().submit(drafting, {}, env, {
    state: 'run.sqlite',
    task: 'approve',
    reply: { text: 'yes' },
  });
  expect(second.status).toBe('done');
  return first.runId;
}

describe('[p20] the spans of a workflow run', () => {
  test('each step sends its attempts under its own span, under the run span, and the end sends the run span', async () => {
    const sender = createRecordingTraceSender();
    const context = open(sender);
    const runId = await runBothSteps(context);

    const bodies = bodiesOf(sender);
    expect(bodies.map(({ endpoint }) => endpoint)).toEqual([collector, collector]);
    expect(bodies[0]?.service).toEqual([{ key: 'service.name', value: { stringValue: 'puni' } }]);
    const [first, second] = bodies.map(({ spans }) => spans);
    const run = runSpanIdsOf(runId);
    const step1 = stepSpanIds(runId, 1);
    const step2 = stepSpanIds(runId, 2);
    expect(
      first?.map(({ name, spanId, parentSpanId, status }) => [name, spanId, parentSpanId, status]),
    ).toEqual([
      ['draft #1', expect.any(String), step1.spanId, { code: 1 }],
      ['drafting step 1', step1.spanId, run.spanId, { code: 1 }],
    ]);
    expect(
      second?.map(({ name, spanId, parentSpanId, status }) => [name, spanId, parentSpanId, status]),
    ).toEqual([
      ['approve #1', expect.any(String), step2.spanId, { code: 1 }],
      ['drafting step 2', step2.spanId, run.spanId, { code: 1 }],
      [`drafting ${runId}`, run.spanId, undefined, { code: 1 }],
    ]);
    const all = [...(first ?? []), ...(second ?? [])];
    expect(new Set(all.map(({ traceId }) => traceId))).toEqual(new Set([run.traceId]));
    expect(new Set(all.map(({ spanId }) => spanId)).size).toBe(all.length);
    expect(all.every(({ kind }) => kind === 1)).toBe(true);
  });

  test("an agent round's TRACEPARENT names its task attempt's span, so the agent's spans nest under it", async () => {
    const sender = createRecordingTraceSender();
    const context = open(sender);
    const runId = await runBothSteps(context);

    const [round] = context.agent.rounds;
    const draft = bodiesOf(sender)[0]?.spans.find(({ name }) => name === 'draft #1');
    expect(round?.telemetry).toEqual({
      kind: 'on',
      endpoint: collector,
      traceparent: `00-${runSpanIdsOf(runId).traceId}-${draft?.spanId ?? ''}-01`,
    });
  });

  test("an attempt span carries the run's session, the attempt's outcome and round, and no prompt or reply", async () => {
    const sender = createRecordingTraceSender();
    const context = open(sender);
    const runId = await runBothSteps(context);

    const [first, second] = bodiesOf(sender).map(({ spans }) => spans);
    const draft = first?.find(({ name }) => name === 'draft #1');
    expect(draft?.attributes).toMatchObject({
      'puni.run.id': runId,
      'puni.workflow.name': 'drafting',
      'enduser.id': 'test',
      'host.name': 'test',
      'puni.task': 'draft',
      'puni.attempt.number': '1',
      'puni.attempt.outcome': 'succeeded',
      'puni.round.try': '1',
    });
    const approve = second?.find(({ name }) => name === 'approve #1');
    expect(approve?.attributes).toMatchObject({ 'puni.attempt.outcome': 'succeeded' });
    expect(Number(approve?.startTimeUnixNano)).toBeLessThan(Number(approve?.endTimeUnixNano));
    const sent = JSON.stringify(sender.sent);
    expect(sent).not.toContain('secret recipe');
    expect(sent).not.toContain('green tea');
  });

  test('a step continued from the same point in two processes sends the same span ids', async () => {
    const sender = createRecordingTraceSender();
    const { engine, env } = open(sender);
    await engine().start(drafting, {}, { inputs: {}, env, state: 'run.sqlite', ...choice });
    const copy = mkdtempSync(join(tmpdir(), 'puni-graph-spans-copy-'));
    directories.push(copy);
    cpSync(env.workspace.root, copy, { recursive: true });
    const reply = { state: 'run.sqlite', task: 'approve', reply: { text: 'yes' } };

    await engine().submit(drafting, {}, env, reply);
    await engine().submit(drafting, {}, testEnv(copy), reply);

    const [, here, there] = bodiesOf(sender).map(({ spans }) =>
      spans.map(({ name, traceId, spanId, parentSpanId }) => [name, traceId, spanId, parentSpanId]),
    );
    expect(here).toHaveLength(3);
    expect(there).toEqual(here);
  });

  test('a cancelled run sends its open attempts and its span, ended in error', async () => {
    const sender = createRecordingTraceSender();
    const { engine, env } = open(sender);
    const first = await engine().start(
      drafting,
      {},
      { inputs: {}, env, state: 'run.sqlite', ...choice },
    );
    await engine().cancel(drafting, {}, env, 'run.sqlite', 'not needed');

    const spans = bodiesOf(sender).at(-1)?.spans;
    const run = runSpanIdsOf(first.runId);
    expect(spans?.map(({ name, parentSpanId, status }) => [name, parentSpanId, status])).toEqual([
      ['approve #1', run.spanId, { code: 2, message: 'cancelled' }],
      [`drafting ${first.runId}`, undefined, { code: 2, message: 'cancelled' }],
    ]);
    expect(spans?.[1]?.attributes['puni.run.outcome']).toBe('cancelled');
  });

  test('a host without telemetry.json sends nothing', async () => {
    const sender = createRecordingTraceSender();
    const context = open(sender, false);
    await runBothSteps(context);

    expect(sender.sent).toEqual([]);
    expect(context.agent.rounds[0]?.telemetry).toEqual({ kind: 'off' });
  });

  test('a collector that cannot be reached never fails the run: each step reports it to its observer', async () => {
    const sender = createRecordingTraceSender('connection refused');
    const { engine, env } = open(sender);
    const reports: PuniRunStepProgress[] = [];
    const observe = (report: PuniRunStepProgress) => void reports.push(report);

    const first = await engine().start(
      drafting,
      {},
      {
        inputs: {},
        env,
        state: 'run.sqlite',
        ...choice,
        observe,
      },
    );
    const second = await engine().submit(
      drafting,
      {},
      env,
      { state: 'run.sqlite', task: 'approve', reply: { text: 'yes' } },
      { observe },
    );

    expect([first.status, second.status]).toEqual(['needs_agent', 'done']);
    expect(reports.filter(({ kind }) => kind === 'spans_unsent')).toEqual([
      {
        kind: 'spans_unsent',
        text: `2 spans could not be sent to ${collector}: connection refused`,
      },
      {
        kind: 'spans_unsent',
        text: `3 spans could not be sent to ${collector}: connection refused`,
      },
    ]);
  });
});
