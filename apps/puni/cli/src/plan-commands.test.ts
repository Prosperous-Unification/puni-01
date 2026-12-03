import { describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { planReplies } from '@puni-monorepo/shared-plan';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** Whether every object in `schema` is closed. */
function isClosed(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null) return true;
  const open = Reflect.get(schema, 'type') === 'object';
  return (
    !(open && Reflect.get(schema, 'additionalProperties') !== false) &&
    Object.values(schema).every(isClosed)
  );
}

describe('the reply schemas of a plan', () => {
  test.each(Object.entries(planReplies))(
    '%s is closed, and has a strict form with no union, pattern or range',
    (_, schema) => {
      const json = { ...schema.toJsonSchema({ dialect: null }) };
      expect(isClosed(json)).toBe(true);
      const strict = strictReplySchema(json);
      expect(strict).toHaveProperty('schema');
      expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf|pattern|minimum|maximum)"/u);
    },
  );
});

test('navigator plan advance refuses a plan it cannot read, in process', async () => {
  const puni = openInProcessPuni();
  const run = await puni.run(['navigator', 'plan', 'advance', '--input', '{}'], '/');
  await puni.close();
  expect(run).toEqual({
    code: 2,
    stdout: '',
    stderr: 'error: the plan cannot be read: the plan is not a JSON object\n',
  });
});

test('navigator plan export writes the file of a plan of a real records repository, in process', async () => {
  const state = makeStateRepository(scratchDirectories);
  const records = join(dirname(state), 'demo-records');
  const path = 'nav/plans/2031-04-01-a.md';
  const ref = { path: 'nav/intents/2031-04-01-a.md', digest: 'a'.repeat(64) };
  const at = '2031-04-05T06:07:08.000Z';
  const days = { optimistic: 1, realistic: 1, pessimistic: 1 };
  const entry = {
    ...{ number: '010', name: 'It is there', type: null, notes: '', traces: [], evidence: ['a'] },
    ...{ delivery: 'pr', estimates: [{ step: 'build', ...days }], dependsOn: [], priority: null },
  };
  const plan = {
    record: { title: 'A plan', topics: 'planning', summary: 'What it says.' },
    goal: 'Do it.',
    steps: [{ code: 'build', title: 'Build' }],
    estimating: {
      ...{ method: 'pert', pertWeights: days },
      ...{ rounding: 'exact', depReach: 'whole-item' },
    },
    ...{ workItems: [entry], dispositions: [], openQuestions: [] },
  };
  const digest = digestOfDraft([plan, []]);
  const by = { kind: 'person', id: 'owner' };
  const document = {
    ...{ schema: 'puni.plan/1', revision: 1, run: { id: 'r', startedAt: at, endedAt: at } },
    ...{ derivedFrom: ref, replaces: [], unchecked: [], settings: {}, rounds: [] },
    reviews: [{ digest, verdict: 'accept', by, at }],
    ...{ stress: 'off', outcome: 'accepted' },
    acceptance: { kind: 'owner', digest, by },
    plan,
  };
  const text = `---\nkind: plan\n---\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`;
  writeRepositoryFile(records, path, text);
  runGit(records, ['init', '-q']);
  const puni = openInProcessPuni();
  const asked = ['navigator', 'plan', 'export', '--format', 'wbs-plan', '--budget-factor', '2'];
  const run = await puni.run([...asked, path], state);
  await puni.close();
  expect([run.code, run.stderr]).toEqual([0, 'step codes: build\n']);
  expect(JSON.parse(run.stdout)).toMatchObject({
    document: { format: 'wbs-plan', version: 11 },
    settings: { name: 'A plan', budgetFactor: 2, timezone: 'UTC' },
    workItems: [{ frozenNumber: '010' }],
  });
});
