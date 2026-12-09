import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { envKey } from '@puni-monorepo/shared-workflow';
import { findVisits } from './point-tasks';
import { reviewWorkflow, type PuniReviewSdk } from './review';

const env = {
  host: { id: 'h', platform: 'linux', labels: {} },
  workspace: { root: '/repo' },
  actor: { kind: 'person', id: 'ada' },
  secrets: {},
};

test('[p20] a code review checks its working tree before it settles the points it scored', async () => {
  const checked: string[] = [];
  const puni = {
    burokrat: {
      review: {
        next: ({ input }: { readonly input: { readonly state: string } }) => {
          checked.push(input.state);
          return Promise.reject(new Error('the working tree changed since the review started'));
        },
      },
    },
  } as unknown as PuniReviewSdk;
  /** The settle node as LangGraph holds it, which the workflow's own type does not show. */
  const settle = reviewWorkflow.build(puni).nodes['settle'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  const state = { puniInputs: { journal: '/repo/review.json' }, points: [] };

  const settled = settle.runnable.invoke(state, { configurable: { [envKey]: env } });

  await rejects(settled, /the working tree changed since the review started/u);
  expect(checked).toEqual(['/repo/review.json']);
});

test('[p20] a review asks for no more discovery runs than the visits of find, from its input or its request', async () => {
  const started: unknown[] = [];
  const puni = {
    burokrat: {
      review: {
        start: ({ input }: { readonly input: unknown }) => {
          started.push(input);
          return Promise.resolve({ output: { criteria: [], maxRuns: findVisits + 1 } });
        },
      },
    },
  } as unknown as PuniReviewSdk;
  /** The start node as LangGraph holds it, which the workflow's own type does not show. */
  const start = reviewWorkflow.build(puni).nodes['start'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  const begin = (inputs: Readonly<Record<string, string>>) =>
    start.runnable.invoke({ puniInputs: inputs }, { configurable: { [envKey]: env } });
  const tooMany = `the review asks for ${String(findVisits + 1)} discovery runs; a review run makes at most ${String(findVisits)}`;
  /** A task's failure reaches the graph's caller as the cause of the one LangGraph checkpoints. */
  const refusedTooMany = (caught: unknown) =>
    caught instanceof Error && caught.cause instanceof Error && caught.cause.message === tooMany;

  await rejects(
    begin({ template: 'code-quality', runs: String(findVisits + 1), save: 'off' }),
    refusedTooMany,
  );
  expect(started).toEqual([]);
  await rejects(
    begin({ request: 'request.json', journal: '/repo/review.json', save: 'off' }),
    refusedTooMany,
  );
  expect(started).toHaveLength(1);
});

test('[p30] research verification refuses a missing report draft before handoff', async () => {
  const verify = reviewWorkflow.build({} as PuniReviewSdk).nodes['verify'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  await rejects(
    verify.runnable.invoke(
      { puniInputs: {}, puniTurns: {}, points: [] },
      { configurable: { [envKey]: env } },
    ),
    (caught) =>
      caught instanceof Error &&
      caught.cause instanceof Error &&
      /the run kept no research report draft/u.test(caught.cause.message),
  );
});
