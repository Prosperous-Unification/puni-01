import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  closeAfterEach,
  hostFileSystem,
  hostRunStores,
  manualTimers,
  noCheckouts,
  performingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import {
  agentTask,
  type GraphWorkflow,
  puniChannels,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { DiBag } from 'di-bag';
import { plan, type PlanSdk } from './plan';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const State = Annotation.Root({ ...puniChannels });
type Shape = typeof State.State;

/** A `plan` of an earlier shape: it waits for its owner's review of an intent's plan. */
const earlier: GraphWorkflow<PlanSdk> = {
  name: 'plan',
  description: 'Plan the work of an accepted intent.',
  revision: 3,
  inputs: { intent: { description: 'The intent.' } },
  build: () =>
    new StateGraph(State)
      .addNode(
        ...agentTask<Shape, object>('review', {
          performer: 'person',
          instructions: 'Review the plan.',
          input: () => null,
          reply: {
            schema: type({ verdict: 'string' }),
            judge: () => Promise.resolve({ kind: 'accepted', update: {} }),
          },
          then: END,
        }),
      )
      .addEdge(START, 'review'),
};

function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'puni-plan-'));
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
  return { engine, env: testEnv(root) };
}

describe('a run of an earlier plan', () => {
  test('is refused by this plan, which names why, and finishes with the definition that started it', async () => {
    const { engine, env } = openEngine();
    const puni = {} as PlanSdk;
    const started = await engine.start(earlier, puni, {
      inputs: { intent: 'nav/intents/tea.md' },
      env,
      state: 'run.sqlite',
    });
    expect(started).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'review' }] });

    await rejects(
      engine.next(plan, puni, env, 'run.sqlite'),
      /the workflow plan changed since the run kept in .*run\.sqlite started; finish it with the earlier definition or start a new run/u,
    );
    const submission = { state: 'run.sqlite', task: 'review', reply: { verdict: 'accept' } };
    expect(await engine.submit(earlier, puni, env, submission)).toMatchObject({ status: 'done' });
  });
});
