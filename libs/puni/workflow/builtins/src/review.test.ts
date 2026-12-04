import { expect, test } from 'bun:test';
import { envKey } from '@puni-monorepo/shared-workflow';
import { review, type ReviewSdk } from './review';

const env = {
  host: { id: 'h', platform: 'linux', labels: {} },
  workspace: { root: '/repo' },
  actor: { kind: 'person', id: 'ada' },
  secrets: {},
};

test('a code review checks its working tree before it settles the points it scored', async () => {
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
  } as unknown as ReviewSdk;
  const settle = review.build(puni).nodes['settle'];
  const state = { puniInputs: { journal: '/repo/review.json' }, points: [] };

  const settled = settle?.runnable.invoke(state, { configurable: { [envKey]: env } });

  await expect(settled).rejects.toThrow('the working tree changed since the review started');
  expect(checked).toEqual(['/repo/review.json']);
});
