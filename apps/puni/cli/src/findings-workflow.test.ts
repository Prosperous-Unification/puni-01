import { beforeAll, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import { buildInspectTemplate, openInspect, ticketOf } from './inspect.test-host';

const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildInspectTemplate(templates);
});

const point = {
  kind: 'improvement',
  title: 'Explain timeouts',
  criteria: ['clarity'],
  evidence: ['README.md:1'],
  options: [
    { id: 'a', text: 'Say it.', consequences: 'Clear.', effect: 'change', reversible: true },
    { id: 'b', text: 'Leave it.', consequences: 'Unclear.', effect: 'none', reversible: true },
  ],
};
const answers = {
  find: [
    { run: 1, candidates: [point] },
    { run: 2, candidates: [] },
  ],
  merge: [{ duplicates: [] }],
  score: [
    {
      scores: [
        {
          point: 'f-1',
          impact: 5,
          rationale: 'People read it.',
          weights: [
            { option: 'a', weight: 4 },
            { option: 'b', weight: 1 },
          ],
          other: 0,
        },
      ],
    },
  ],
};

/** A performed run of `findings`, scored by another model, or by the one that found its points. */
async function review(oneModel?: true) {
  const host = openInspect(scratch, template, answers, {
    workflow: 'findings',
    ...(oneModel === undefined ? {} : { oneModel }),
  });
  const request = join(host.parent, 'request.json');
  writeFileSync(
    request,
    JSON.stringify({
      subject: 'Diagnostics',
      instruction: 'Check them.',
      criteria: [{ id: 'clarity', goal: 'Make diagnostics clear.' }],
    }),
  );
  return host.start(
    {
      request,
      journal: join(host.parent, 'review.json'),
      ...{ title: 'Review', topics: 'review', summary: 'Check it.' },
    },
    '--profile',
    'asking',
  );
}

test('another model scores the findings: one that found them is refused, and the round is handed out', async () => {
  const scored = await review();
  expect(scored.status).toBe('done');
  const handed = await review(true);
  expect(ticketOf(handed)).toMatchObject({
    task: 'score',
    refusal: 'm-ask wrote what it would score; let another model score it',
  });
});
