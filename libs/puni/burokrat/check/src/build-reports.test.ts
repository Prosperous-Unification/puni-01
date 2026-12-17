import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { buildDigest, finalReviewBar, judgeForm2 } from '@puni-monorepo/shared-plan';
import { formatReviewBody, type PuniPlanForm2 } from '@puni-monorepo/shared-records';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { readFileSync, rmSync } from 'node:fs';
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

/** Writes the plan record at `path` holding `held`, its front matter given `fields` besides the usual. */
function writePlan(path: string, held: object, fields: Readonly<Record<string, string>>): void {
  const front = { 'puni-doc-type': 'record', ...describeRecord(path, fields) };
  writeRecord(records, path, front, completedPlanBody(held));
}

/** The plans the build-report rule finds, of those at `paths`. */
function plansNeedingReports(...paths: readonly string[]): readonly string[] {
  return host.container
    .resolve('recordsCheck')
    .judge(state, records)
    .filter(({ rule, path }) => rule === 'records.build-report' && paths.includes(path))
    .map(({ path }) => path);
}

/** A plan of other content than {@link accepted}, so it never shares its digest. */
const successorPlan = { ...accepted, plan: { ...accepted.plan, goal: 'Ship it again.' } };

/** Where {@link plan}'s successor is filed in `status`. */
const successorAt = (status: string) => `nav/plans/${status}/2031-04-09-ship-it-again.md`;

/** Files {@link plan} completed and superseded by the successor at `successor`, which names it back. */
function supersede(successor: string, fields: Readonly<Record<string, string>> = {}): void {
  writePlan(plan, accepted, { 'superseded-by': successor });
  writePlan(successor, successorPlan, { supersedes: plan, ...fields });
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

  test('a completed plan needs a build report while its reciprocal successor is a draft or a dropped draft, and none once that successor is accepted', () => {
    const successors = [
      { path: successorAt('010-draft'), fields: {}, needsReport: [plan] },
      {
        path: successorAt('040-completed'),
        fields: { 'prev-status': '010-draft' },
        needsReport: [plan],
      },
      { path: successorAt('020-confirmed'), fields: {}, needsReport: [] },
    ];
    for (const { path, fields, needsReport } of successors) {
      supersede(path, fields);
      expect({ path, found: plansNeedingReports(plan) }).toEqual({ path, found: needsReport });
      rmSync(join(records, path));
    }
  });

  test('a superseded plan is not claimed by the report of another plan with identical content', () => {
    const twin = 'nav/plans/040-completed/2031-04-07-ship-it-twin.md';
    write(plan, accepted);
    write(twin, accepted);
    write(report, {
      ...reportOf(['libs/a/a.test.ts']),
      plan: { ...reportOf([]).plan, path: twin },
    });
    expect(plansNeedingReports(plan, twin)).toEqual([plan]);

    supersede(successorAt('020-confirmed'));
    expect(plansNeedingReports(plan, twin)).toEqual([]);
  });

  test('a superseded plan whose accepted successor lies further along the reciprocal chain, past a draft, needs no build report', () => {
    const draft = successorAt('010-draft');
    const confirmed = 'nav/plans/020-confirmed/2031-04-10-ship-it-at-last.md';
    supersede(draft, { 'superseded-by': confirmed });
    writePlan(
      confirmed,
      { ...successorPlan, plan: { ...accepted.plan, goal: 'Ship it at last.' } },
      {
        supersedes: draft,
      },
    );
    expect(plansNeedingReports(plan)).toEqual([]);
  });

  test('a superseded plan needs a build report while the link to its accepted successor is one-sided', () => {
    const successor = successorAt('020-confirmed');
    writePlan(plan, accepted, { 'superseded-by': successor });
    writePlan(successor, successorPlan, {});
    expect(plansNeedingReports(plan)).toEqual([plan]);

    writePlan(plan, accepted, {});
    writePlan(successor, successorPlan, { supersedes: plan });
    expect(plansNeedingReports(plan)).toEqual([plan]);
  });

  test('a superseded plan stays a finding while a damaged report claims it by file name or by digest', () => {
    supersede(successorAt('020-confirmed'));
    const good = reportOf(['libs/a/a.test.ts']);
    write(report, { ...good, plan: { ...good.plan, digest: 'f'.repeat(64) } });
    expect(plansNeedingReports(plan)).toEqual([plan]);

    write(report, {
      ...reportOf([]),
      plan: { ...good.plan, path: 'nav/plans/2031-04-07-gone.md' },
    });
    expect(plansNeedingReports(plan)).toEqual([plan]);
  });

  test('a rules version before it does not judge it', () => {
    writeRulesVersionFiles(state, buildReportRulesVersion - 1);
    write(plan, accepted);
    expect(judge()).toEqual([]);
  });
});
