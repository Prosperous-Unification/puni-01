import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

test('[p20] navigator plan export writes the file of a plan a real records remote has, whatever the checkout holds, in process', async () => {
  const state = makeStateRepository(scratchDirectories);
  const records = join(dirname(state), 'demo-records');
  const path = 'nav/plans/2031-04-01-a.md';
  const at = '2031-04-05T06:07:08.000Z';
  const days = { optimistic: 1, realistic: 1, pessimistic: 1 };
  const entry = {
    ...{ number: '010', name: 'It is there', type: null, notes: '', evidence: ['a'] },
    ...{ delivery: 'pr', estimates: [{ step: 'build', ...days }], dependsOn: [], priority: null },
    ...{ traces: [{ kind: 'goal' }], touches: ['src/a.ts'], docs: ['src/a.ts#a'] },
    tests: [{ name: 'src/a.test.ts', proves: 'it is there' }],
  };
  const plan = {
    record: { title: 'A plan', topics: 'planning', summary: 'What it says.' },
    goal: 'Do it.',
    steps: [{ code: 'build', title: 'Build' }],
    estimating: {
      ...{ method: 'pert', pertWeights: days },
      ...{ rounding: 'exact', depReach: 'whole-item' },
    },
    ...{ workItems: [entry], dispositions: [] },
    scope: { includes: ['It.'], leavesOut: [] },
    design: {
      ...{ overview: 'It.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  };
  const bound = { replaces: [], reshaped: false, size: 'normal' } as const;
  const digest = acceptedForm2Digest({ plan: plan as never, points: [], ...bound });
  const by = { kind: 'person', id: 'owner' };
  const stamp = {
    ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: by, host: 'a-host' },
    ...{ puni: '1.0.0', head: 'abc1234', tree: 'a'.repeat(64), made: { kind: 'handedOut' } },
    refusals: [],
  };
  const document = {
    ...{ schema: 'puni.plan/7', revision: 1, ...bound, settings: {}, rounds: [stamp] },
    run: {
      id: 'r',
      workflow: 'plan',
      definitionDigest: 'd'.repeat(64),
      startedAt: at,
      endedAt: at,
    },
    reviews: [{ digest, verdict: 'accept', by, at }],
    ...{ points: [], confidence: 100, outcome: 'accepted' },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    acceptance: { kind: 'owner', digest, by },
    plan,
  };
  const text = `---\nkind: plan\n---\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`;
  writeRepositoryFile(records, path, text);
  runGit(records, ['init', '-q', '-b', 'trunk']);
  const remote = join(dirname(state), 'remote.git');
  runGit(records, ['init', '-q', '--bare', '-b', 'trunk', remote]);
  runGit(records, ['remote', 'add', 'origin', remote]);
  runGit(records, ['add', path]);
  const commit = ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign'];
  runGit(records, [...commit, '-n', '-m', 'first']);
  runGit(records, ['push', '-q', 'origin', 'trunk']);
  writeRepositoryFile(records, path, text.replace('outcome', 'was'));
  const puni = openInProcessPuni();
  const asked = ['navigator', 'plan', 'export', '--format', 'wbs-plan', '--budget-factor', '2'];
  const run = await puni.run([...asked, path], state);
  runGit(records, ['remote', 'remove', 'origin']);
  const lost = await puni.run([...asked, path], state);
  await puni.close();
  expect([run.code, run.stderr]).toEqual([0, 'step codes: build\n']);
  expect(readdirSync(join(records, '.git/puni/candidates'))).toEqual([]);
  expect([lost.code, lost.stdout]).toEqual([1, '']);
  expect(lost.stderr).toStartWith('error: cannot fetch the default branch of origin');
  expect(JSON.parse(run.stdout)).toMatchObject({
    document: { format: 'wbs-plan', version: 11 },
    settings: { name: 'A plan', budgetFactor: 2, timezone: 'UTC' },
    workItems: [{ frozenNumber: '010' }],
  });
});
