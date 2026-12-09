import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  createCountingIds,
  createHostRunStores,
  createManualTimers,
  createPerformingHost,
  createRecordingTraceSender,
  testEnv,
} from '@puni-monorepo/shared-testing';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createTask, puniChannels } from './graph-tasks';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A credential-shaped sample, built when the test runs so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

const State = Annotation.Root({ ...puniChannels });
type Shape = typeof State.State;
type Update = typeof State.Update;

/** One task that throws an error quoting {@link githubToken}. */
const leaking: PuniGraphWorkflow<object> = {
  name: 'leaking',
  description: 'A task whose failure quotes a credential.',
  inputs: {},
  build: () =>
    new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('fetch', {
          run: () => Promise.reject(new Error(`the remote refused ${githubToken}`)),
        }),
      )
      .addEdge(START, 'fetch')
      .addEdge('fetch', END),
};

function open() {
  const root = mkdtempSync(join(tmpdir(), 'puni-task-failure-'));
  directories.push(root);
  const traceSender = createRecordingTraceSender();
  let tick = 0;
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.UTC(2031, 0, 1, 0, 0, tick++)) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost({
      configuration: { telemetry: { endpoint: 'http://127.0.0.1:4318' } },
      traceSender,
    }),
  });
  return { engine, env: testEnv(root), root, traceSender };
}

/** Every byte the run's SQLite store keeps, its journal files included, as text. */
function storeText(root: string): string {
  return readdirSync(root)
    .filter((name) => name.startsWith('run.sqlite'))
    .map((name) => readFileSync(join(root, name)).toString('latin1'))
    .join('\n');
}

interface SentEvent {
  readonly name: string;
  readonly attributes: readonly { readonly key: string; readonly value: { stringValue: string } }[];
}

/** The `exception` events of every span sent, by span name, with their attributes as an object. */
function exceptionsOf(sender: ReturnType<typeof createRecordingTraceSender>) {
  return sender.sent.flatMap(({ body }) => {
    const spans = (
      body as {
        resourceSpans: { scopeSpans: { spans: { name: string; events?: SentEvent[] }[] }[] }[];
      }
    ).resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans));
    return spans.flatMap((span) =>
      (span.events ?? [])
        .filter((event) => event.name === 'exception')
        .map((event) => ({
          span: span.name,
          attributes: Object.fromEntries(
            event.attributes.map(({ key, value }) => [key, value.stringValue]),
          ),
        })),
    );
  });
}

describe('[p10] a task that throws', () => {
  test('leaves no unredacted text in the checkpoint store, and its attempt keeps the corj report', async () => {
    const { engine, env, root } = open();

    const failed = await engine.start(leaking, {}, { inputs: {}, env, state: 'run.sqlite' });
    const report = await engine.report(leaking, {}, env, 'run.sqlite');

    expect(failed).toMatchObject({ status: 'failed', task: 'fetch', attempt: 1 });
    const [attempt] = report.tasks[0]?.attempts ?? [];
    const reference = attempt?.report?.occurrence_id ?? '';
    expect(reference).toMatch(/^AE_\w+$/u);
    expect(attempt?.reason).toBe('the remote refused [redacted]');
    expect(JSON.stringify(attempt?.report)).toContain('[redacted]');
    const stored = storeText(root);
    expect(stored).toContain(`(report ${reference})`);
    expect(stored).not.toContain(githubToken);
    expect(JSON.stringify([failed, report])).not.toContain(githubToken);
  });

  test("ends its attempt's span and its step's with an exception event of the same redacted report", async () => {
    const { engine, env, traceSender } = open();

    await engine.start(leaking, {}, { inputs: {}, env, state: 'run.sqlite' });
    const report = await engine.report(leaking, {}, env, 'run.sqlite');

    const reference = report.tasks[0]?.attempts[0]?.report?.occurrence_id ?? '';
    const events = exceptionsOf(traceSender);
    expect(events.map(({ span }) => span)).toEqual(['fetch #1', 'leaking step 1']);
    for (const { attributes } of events) {
      expect(attributes).toEqual({
        'exception.type': 'Error',
        'exception.message': 'the remote refused [redacted]',
        'exception.corj': expect.stringContaining(`"occurrence_id":"${reference}"`) as string,
      });
    }
    expect(JSON.stringify(traceSender.sent)).not.toContain(githubToken);
  });
});
