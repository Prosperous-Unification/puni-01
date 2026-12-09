import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import { parseEnv, type PuniRunContext } from '@puni-monorepo/shared-service';
import {
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  testEnv,
} from '@puni-monorepo/shared-testing';
import type {
  PuniAgentAdapter,
  PuniProfileName,
  PuniAdapterRoundOutcome,
  PuniRoundReceipt,
} from './agent-port';
import type { PuniGraphWorkflow } from './graph-description';
import type { PuniRunSubject } from './contract';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createAgentTask, puniChannels, type PuniReplyStamp, createTask } from './graph-tasks';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({ ...puniChannels, text: Annotation<string> });
type Shape = typeof State.State;
type Update = typeof State.Update;
const replySchema = type({ text: 'string' });
const startedAt = '2031-01-01T00:00:00.000Z';

/**
 * A run of `note` (a run task), then `write`, whose judge refuses `coffee`, and `cocoa` without a code, asks again after
 * `more` and accepts the rest, over a fake agent that gives `outcomes` in order. Accepting
 * `once more` starts over. Keeps every stamp and every env's run the tasks were given.
 */
function open(outcomes: readonly PuniAdapterRoundOutcome[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'puni-round-stamp-'));
  directories.push(root);
  const left = [...outcomes];
  const adapter: PuniAgentAdapter = {
    strategy: 'cli',
    agent: 'fake',
    continuation: 'none',
    readSpec: (value) => ({ value: value as { strategy: string; agent: string } }),
    readModel: (value) => ({ value: value as { model: string; effort: string } }),
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => [],
    observeLogin: () =>
      Promise.resolve({ kind: 'observed', login: { billing: 'subscription', method: 'fake' } }),
    performRound: () => Promise.resolve(left.shift() ?? { kind: 'failed', reason: 'no outcome' }),
  };
  // Every instant is a second later, so the run's start is told apart from a step's.
  let tick = 0;
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.parse(startedAt) + 1000 * tick++) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost({
      configuration: {
        profiles: {
          profiles: {
            writer: {
              agent: { strategy: 'cli', agent: 'fake' },
              model: { model: 'm-asked', effort: 'high' },
              limits: { refusals: 2 },
            },
          },
        },
      },
      agentAdapters: [{ strategy: 'cli', agent: 'fake', load: () => Promise.resolve(adapter) }],
    }),
  });
  const stamps: PuniReplyStamp[] = [];
  const runs: (PuniRunContext | undefined)[] = [];
  const workflow: PuniGraphWorkflow<object> = {
    name: 'writing',
    description: 'Write a text.',
    inputs: {},
    build: () =>
      new StateGraph(State)
        .addNode(
          ...createTask<Shape, Update>('note', {
            run: (_state, env) => {
              runs.push(parseEnv(JSON.parse(JSON.stringify(env)))?.run);
              return Promise.resolve({});
            },
          }),
        )
        .addNode(
          ...createAgentTask<Shape, Update, typeof replySchema>('write', {
            visits: 2,
            instructions: 'Write a text.',
            input: () => null,
            reply: {
              schema: replySchema,
              judge: ({ text }, _state, env, stamp) => {
                stamps.push(stamp);
                runs.push(env.run);
                if (text === 'coffee') {
                  return Promise.resolve({ kind: 'refused', reason: 'not tea', code: 'drink' });
                }
                if (text === 'cocoa') return Promise.resolve({ kind: 'refused', reason: text });
                if (text === 'more') return Promise.resolve({ kind: 'again', nextInput: 2 });
                return Promise.resolve({ kind: 'accepted', update: { text } });
              },
            },
            then: {
              route: ({ text }) => (text === 'once more' ? 'note' : END),
              targets: ['note', END],
            },
          }),
        )
        .addEdge(START, 'note')
        .addEdge('note', 'write'),
  };
  const env = testEnv(root);
  const state = 'run.sqlite';
  const profileChoice = { profile: 'writer' as PuniProfileName, byHint: {} };
  return {
    stateFile: join(root, state),
    stamps,
    runs,
    start: (subject?: PuniRunSubject) =>
      engine.start(
        workflow,
        {},
        { inputs: {}, env, state, ...(subject === undefined ? {} : { subject }) },
      ),
    perform: () => engine.start(workflow, {}, { inputs: {}, env, state, profileChoice }),
    next: () => engine.next(workflow, {}, env, state),
    submit: (reply: unknown) => engine.submit(workflow, {}, env, { state, task: 'write', reply }),
  };
}

const receipt = (usage?: PuniRoundReceipt['usage']): PuniRoundReceipt => ({
  model: 'm-used',
  login: { billing: 'subscription', method: 'fake' },
  usage,
});
const replied = (text: string, usage?: PuniRoundReceipt['usage']): PuniAdapterRoundOutcome => ({
  kind: 'replied',
  reply: { text },
  receipt: receipt(usage),
});
const missing = { input: 'missing', output: 'missing' } as const;
const tried = { strategy: 'cli', agent: 'fake', model: 'm-used', effort: 'high' } as const;

describe('[p20] the stamp a judge is given with a reply', () => {
  test('names each try of a performed round, a failed one among them, with its tokens', async () => {
    const run = open([
      { kind: 'failed', reason: 'it fell over' },
      replied('tea', { inputTokens: 10, outputTokens: 0 }),
    ]);

    await run.perform();
    const done = await run.next();

    expect(done.status).toBe('done');
    expect(run.stamps).toEqual([
      {
        made: {
          kind: 'performed',
          tries: [
            { ...tried, model: 'm-asked', tokens: { input: 'missing', output: 'missing' } },
            { ...tried, tokens: { input: 10, output: 0 } },
          ],
        },
        refusals: [],
      },
    ]);
  });

  test('says which tokens are missing', async () => {
    const none = open([replied('tea')]);
    const some = open([replied('tea', { outputTokens: 4 })]);

    await none.perform();
    await some.perform();

    expect([none, some].map(({ stamps }) => stamps[0]?.made)).toEqual([
      { kind: 'performed', tries: [{ ...tried, tokens: { input: 'missing', output: 'missing' } }] },
      { kind: 'performed', tries: [{ ...tried, tokens: { input: 'missing', output: 4 } }] },
    ]);
  });

  test('says a reply was handed out, and keeps refusals through rounds until one is accepted', async () => {
    const run = open();
    await run.start();

    await run.submit({ text: 'coffee' });
    await run.submit({ text: 'cocoa' });
    await run.submit({ text: 7 });
    await run.submit({ text: 'more' });
    await run.submit({ text: 'once more' });
    await run.submit({ text: 'tea' });

    const made = { kind: 'handedOut' } as const;
    const [coffee, cocoa] = [
      { code: 'judge', judged: 'drink', made } as const,
      { code: 'judge', made } as const,
    ];
    const refusals = [coffee, cocoa, { code: 'schema', made } as const];
    expect(run.stamps).toEqual([
      { made, refusals: [] },
      { made, refusals: [coffee] },
      { made, refusals },
      { made, refusals },
      { made, refusals: [] },
    ]);
  });

  test('a task refused until it is handed out keeps how each refused reply was made, without the agent text', async () => {
    const usage = { inputTokens: 10, outputTokens: 4 };
    const run = open([
      { kind: 'unreadable', text: 'some words', receipt: receipt(usage) },
      { kind: 'failed', reason: 'it fell over' },
      replied('coffee'),
    ]);

    await run.perform();
    const out = await run.next();
    await run.submit({ text: 'tea' });

    expect(out.status).toBe('needs_agent');
    expect(run.stamps.at(-1)).toEqual({
      made: { kind: 'handedOut' },
      refusals: [
        {
          code: 'unreadable',
          made: { kind: 'performed', tries: [{ ...tried, tokens: { input: 10, output: 4 } }] },
        },
        {
          code: 'judge',
          judged: 'drink',
          made: {
            kind: 'performed',
            tries: [
              { ...tried, model: 'm-asked', tokens: missing },
              { ...tried, tokens: missing },
            ],
          },
        },
      ],
    });
  });
});

test('[p20] the env of a run task and of a judge names the run, what it started from and is about, the task and its key', async () => {
  const run = open();
  const subject = { projectId: 'p', projectRevision: 2, workPackageId: 'wp', workItemId: 'wi' };

  const { runId } = await run.start(subject);
  await run.submit({ text: 'tea' });

  const state = run.stateFile;
  const definitionDigest = expect.stringMatching(/^[0-9a-f]{64}$/u) as string;
  const expected = { runId, workflow: 'writing', startedAt, definitionDigest, subject, state };
  const key = expect.any(String) as string;
  expect(run.runs).toMatchObject([
    { ...expected, task: 'note', executionKey: key },
    { ...expected, task: 'write', executionKey: key },
  ]);
});
