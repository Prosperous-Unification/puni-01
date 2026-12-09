import { afterEach, expect, test } from 'bun:test';
import { equal, rejects } from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  fixtureRemotes,
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createPerformingHost,
  testEnv,
  createWorkspaceSandboxes,
} from '@puni-monorepo/shared-testing';
import { PuniCheckoutMissing } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import type { PuniProfileName } from './agent-port';
import type { PuniRunSandbox } from './contract';
import type { PuniGraphWorkflow } from './graph-description';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createAgentTask, puniChannels } from './graph-tasks';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const State = Annotation.Root({ ...puniChannels });
type Shape = typeof State.State;

/** A workflow of one task, handed out. */
const asking: PuniGraphWorkflow<object> = {
  name: 'asking',
  description: 'Ask.',
  inputs: {},
  build: () =>
    new StateGraph(State)
      .addNode(
        ...createAgentTask<Shape, Partial<Shape>>('ask', {
          pin: 'handOut',
          instructions: 'Answer.',
          input: () => null,
          reply: {
            schema: type({}),
            judge: () => Promise.resolve({ kind: 'accepted', update: {} }),
          },
          then: END,
        }),
      )
      .addEdge(START, 'ask'),
};

const entry = (kind: 'system-state' | 'system-records') => ({
  type: kind,
  remote: { type: 'github', url: fixtureRemotes[kind] } as const,
});
const registry = {
  thisType: 'system-state',
  rulesVersion: 1,
  rulesVersionKey: 'rules-version',
  repos: { 'system-state': entry('system-state'), 'system-records': entry('system-records') },
  partitionReadWhen: new Map<string, string>(),
} as const;

/**
 * A run of `asking` in the sandbox `sandbox`, first opened from `one/app`, and a step of it asked
 * for from `<place>/app`. A checkout's records repository is the directory `records` beside it.
 */
async function openRun(sandbox = 'one/run', withHead = true) {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-origin-'));
  directories.push(root);
  for (const path of ['one/records', 'one/run', 'one/app', 'two/records', 'two/app', 'bare/app']) {
    mkdirSync(join(root, path), { recursive: true });
  }
  const first = join(root, 'one', 'app');
  const given: unknown[] = [];
  const starts: unknown[] = [];
  let head: string | undefined = withHead ? 'a'.repeat(40) : undefined;
  const engine = createGraphWorkflowEngine({
    runStores: createHostRunStores(),
    clock: { now: () => new Date(Date.UTC(2031, 0, 1)) },
    timers: createManualTimers().timers,
    ids: createCountingIds(),
    ...createPerformingHost({
      runSandboxes: {
        ...createWorkspaceSandboxes(),
        headOf: () => Promise.resolve(head),
        open: ({ root: asked, kind, opened, startCommit }) => {
          given.push(opened);
          starts.push(startCommit);
          return Promise.resolve({
            kind,
            directory: join(root, sandbox),
            openedFrom: first,
            ...(asked === first ? {} : { askedFrom: asked }),
            environment: {},
          } satisfies PuniRunSandbox);
        },
      },
    }),
    checkoutRegistry: {
      locate: (cwd) => ({
        root: cwd,
        type: basename(cwd) === 'records' ? 'system-records' : 'system-state',
        registry,
      }),
      resolve: (found) => {
        if (found.type === 'system-records') return found;
        const records = join(dirname(found.root), 'records');
        if (!existsSync(records)) {
          throw new PuniCheckoutMissing({
            details: {
              rule: 'repository.checkout',
              path: '.',
              type: 'system-records',
              root: records,
              url: 'https://example.com/records.git',
            },
          });
        }
        return { ...found, root: records };
      },
    },
  });
  const state = join(root, 'run.sqlite');
  const profileChoice = { profile: 'writer' as PuniProfileName, byHint: {} };
  const started = await engine.start(
    asking,
    {},
    { inputs: {}, env: testEnv(first), state, profileChoice },
  );
  equal(started.status, 'needs_agent');
  head = 'b'.repeat(40);
  return {
    root,
    given,
    starts,
    next: (place: string) => engine.next(asking, {}, testEnv(join(root, place, 'app')), state),
  };
}

test('[p20] a run is not continued from a checkout with another records repository', async () => {
  const { root, next } = await openRun();

  await rejects(next('two'), {
    message: `the run was opened from ${root}/one/app and files its records in ${root}/one/records, but ${root}/two/app files its records in ${root}/two/records; continue the run from ${root}/one/app`,
  });
  expect((await next('one')).status).toBe('needs_agent');
});

test('[p30] a run is continued where no other records repository can be told', async () => {
  const run = await openRun();
  const inRecords = await openRun('one/records');

  expect((await run.next('bare')).status).toBe('needs_agent');
  expect((await inRecords.next('two')).status).toBe('needs_agent');
});

test('[p20] a later step gives the sandbox as it was first opened', async () => {
  const { root, given, next } = await openRun();

  await next('bare');

  expect(given).toEqual([
    undefined,
    { kind: 'worktree', directory: join(root, 'one/run'), openedFrom: join(root, 'one/app') },
  ]);
});

test('[p20] every sandbox is asked for at the commit the run started at, when there was one', async () => {
  const { starts, next } = await openRun();
  const bare = await openRun('one/run', false);

  await next('one');
  await bare.next('one');

  expect(starts).toEqual(['a'.repeat(40), 'a'.repeat(40)]);
  expect(bare.starts).toEqual([undefined, undefined]);
});
