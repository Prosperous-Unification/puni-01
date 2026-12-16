import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { buildDigest, finalReviewBar, judgeForm2 } from '@puni-monorepo/shared-plan';
import { formatReviewBody, type PuniPlanForm2 } from '@puni-monorepo/shared-records';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import {
  describeRecord,
  makeRepositoryPair,
  writeRulesVersionFiles,
  writeRecord,
} from './repository-pair.test-host';
import { acceptedPlan as accepted, completedPlanBody } from './build-reports.test-host';
import { buildReportRulesVersion } from './rules/builds.rule';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const plan = 'nav/plans/040-completed/2031-04-07-ship-it.md';
const report = 'bur/assessments/040-completed/2031-04-08-build-of-ship-it.md';
let state = '';
let records = '';
let host: PuniTestCheckHost;

const review = 'bur/assessment-reviews/020-confirmed/2031-04-08-final-review.md';
const run = {
  ...{ id: 'run-1', workflow: 'review', definitionDigest: 'e'.repeat(64) },
  startedAt: '2031-04-08T06:07:08.000Z',
};
/** Files the final review of `commit` holding a finding of `impact`, by `workflow`'s run. */
const fileReview = (commit: string, impact: number, workflow = 'review') => {
  writeRecord(
    records,
    review,
    { 'puni-doc-type': 'record', ...describeRecord(review, { commit }) },
    formatReviewBody({
      ...{ subject: commit, instruction: 'Review it.', runs: [1], maxRuns: 1 },
      criteria: [{ id: 'clear', goal: 'Clear code.' }],
      template: { id: 'code-quality', version: '1' },
      run: { ...run, workflow },
      stop: 'run-limit',
      findings: [
        {
          ...{
            id: 'f-1',
            title: 'Name the timeout',
            criteria: ['clear'],
            evidence: ['a.ts:1'],
          },
          ...{ improvement: 'Name it.', impact, rationale: 'Readers guess it.' },
        },
      ],
    }),
  );
};

beforeAll(() => {
  host = openCheckHost();
});
afterAll(async () => {
  await host.close();
});
beforeEach(() => {
  const pair = makeRepositoryPair(scratchDirectories, 5);
  state = pair.state;
  records = pair.records;
  writeRulesVersionFiles(state, buildReportRulesVersion);
  fileReview('abcdef1', finalReviewBar - 1);
  runGit(records, ['add', '-A']);
  runGit(records, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'records']);
});

/** The build report of {@link accepted}, its leaf citing `tests`, its final review {@link review}. */
const reportOf = (tests: readonly string[]) => ({
  schema: 'puni.assessment/4',
  plan: {
    path: plan,
    digest: buildDigest(accepted as unknown as Extract<PuniPlanForm2, { plan: unknown }>),
  },
  gate: { revision: 'abcdef1', passed: true },
  run: { ...run, workflow: 'build' },
  review: { record: review },
  leaves: [
    {
      ...{ number: '010', commits: ['abcdef0'], tests, docs: ['wiki/a.md'] },
      ...{ scores: [90], points: [], docsNone: [] },
    },
  ],
});

/** Writes the record at `path` in the records repository, holding `held` as its data. */
function write(path: string, held: object): void {
  const fields = { 'puni-doc-type': 'record', ...describeRecord(path, {}) };
  writeRecord(records, path, fields, completedPlanBody(held));
}

/** The findings of the records check about the plan or its report, as rule and path; the fixture's older records are left out. */
function judge() {
  return host.container
    .resolve('recordsCheck')
    .judge(state, records)
    .filter(({ path }) => path === plan || path === report)
    .map(({ path, rule }) => ({ rule, path }));
}

describe('[p20] records.build-report', () => {
  test('its accepted plan is a valid plan of form 2', () => {
    expect(judgeForm2(accepted as unknown as Parameters<typeof judgeForm2>[0], Infinity)).toEqual(
      [],
    );
  });

  test('a completed plan of form 2 without a build report of its digest is a finding', () => {
    write(plan, accepted);
    expect(judge()).toEqual([{ rule: 'records.build-report', path: plan }]);
  });

  test('a build report of its digest that cites the evidence passes it', () => {
    write(plan, accepted);
    write(report, reportOf(['libs/a/a.test.ts']));
    expect(judge()).toEqual([]);
  });

  test('a build report that leaves out a test of a leaf is a finding', () => {
    write(plan, accepted);
    write(report, reportOf([]));
    expect(judge()).toEqual([{ rule: 'records.build-report', path: plan }]);
  });

  test('a build report naming another plan, citing a leaf twice, or a score under 80% is a finding', () => {
    write(plan, accepted);
    const good = reportOf(['libs/a/a.test.ts']);
    const [leaf] = good.leaves;
    const wrong = [
      { ...good, plan: { ...good.plan, path: 'nav/plans/040-completed/2031-04-07-another.md' } },
      { ...good, leaves: [...good.leaves, ...good.leaves] },
      { ...good, leaves: [{ ...leaf, scores: [79] }] },
    ];
    for (const held of wrong) {
      write(report, held);
      expect(judge()).toEqual([{ rule: 'records.build-report', path: plan }]);
    }
  });

  test('a build report of puni.assessment/3 reads its scores from 0 to 1 as percentages', () => {
    write(plan, accepted);
    const good = reportOf(['libs/a/a.test.ts']);
    const [leaf] = good.leaves;
    const asFiled = (score: number) => ({
      ...good,
      schema: 'puni.assessment/3',
      leaves: [{ ...leaf, scores: [score] }],
    });
    write(report, asFiled(0.8));
    expect(judge()).toEqual([]);
    write(report, asFiled(0.795));
    expect(judge()).toEqual([{ rule: 'records.build-report', path: plan }]);
  });

  test('a report needs a final review that a review run filed of its revision and that passes', () => {
    write(plan, accepted);
    const v3 = (record: string) => ({ ...reportOf(['libs/a/a.test.ts']), review: { record } });
    write(report, v3(review));
    expect(judge()).toEqual([]);
    write(report, v3(review.replace('020-confirmed', '040-completed')));
    expect(judge()).toEqual([]);
    const breaches: readonly (() => void)[] = [
      () => {
        fileReview('abcdef1', finalReviewBar);
      },
      () => {
        fileReview('abcdef9', 1);
      },
      () => {
        fileReview('abcdef1', 1, 'build');
      },
      () => {
        fileReview('abcdef1', 1);
        write(report, v3('bur/assessment-reviews/020-confirmed/2031-04-08-none.md'));
      },
    ];
    for (const breach of breaches) {
      write(report, v3(review));
      breach();
      expect(judge()).toEqual([{ rule: 'records.build-report', path: plan }]);
    }
  });

  test('a finding that shares the cited file name does not change which review resolves', () => {
    write(plan, accepted);
    write(report, reportOf(['libs/a/a.test.ts']));
    const finding = `bur/findings/020-confirmed/${posix.basename(review)}`;
    writeRecord(records, finding, { 'puni-doc-type': 'record', ...describeRecord(finding) });
    expect(judge()).toEqual([]);
  });

  test('a cited review whose file name two final reviews have is named as ambiguous', () => {
    write(plan, accepted);
    write(report, reportOf(['libs/a/a.test.ts']));
    const twin = review.replace('020-confirmed', '040-completed');
    writeRepositoryFile(records, twin, readFileSync(join(records, review), 'utf8'));

    const [breach, ...others] = host.container
      .resolve('recordsCheck')
      .judge(state, records)
      .filter(({ path }) => path === plan);

    expect(others).toEqual([]);
    expect(breach?.message).toContain(`the final review ${review} is ambiguous`);
    expect(breach?.message).toContain(twin);
  });

  test('a rules version before it does not judge it', () => {
    writeRulesVersionFiles(state, buildReportRulesVersion - 1);
    write(plan, accepted);
    expect(judge()).toEqual([]);
  });
});
