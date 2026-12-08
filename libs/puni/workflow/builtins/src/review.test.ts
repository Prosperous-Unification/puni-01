import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { envKey } from '@puni-monorepo/shared-workflow';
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
