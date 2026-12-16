import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { acceptedForm2Digest, buildDigest } from '@puni-monorepo/shared-plan';
import { formatReviewBody, type PuniPlanForm2, recordsModule } from '@puni-monorepo/shared-records';
import { closeAfterEach, createMemoryHost } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { posix } from 'node:path';
import type { PuniBuildHostRequirements } from './build-host';
import { buildReportPublication } from './build-report-publication';

const track = closeAfterEach();
type Built = Extract<PuniPlanForm2, { plan: unknown }>;
const owner = { kind: 'person', id: 'owner' } as const;
const at = '2031-04-07T00:00:00Z';
const root = '/records';
const planPath = 'nav/plans/040-completed/2031-04-07-ship-it.md';
const reportPath = 'bur/assessments/040-completed/2031-04-08-build-of-ship-it.md';
const reviewPath = 'bur/assessment-reviews/020-confirmed/2031-04-08-final-review.md';

const work: Built['plan'] = {
  record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
  ...{ goal: 'Ship it.', steps: [{ code: 'build', title: 'Build' }], dispositions: [] },
  estimating: {
    ...{ method: 'pert', rounding: 'exact', depReach: 'whole-item' },
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  workItems: [
    {
      ...{ number: '010', name: 'Ship', type: null, notes: '', evidence: ['shown'] },
      ...{ delivery: 'pr', dependsOn: [], priority: null, traces: [] },
      estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 2 }],
      touches: ['libs/a'],
      tests: [{ name: 'libs/a/a.test.ts', proves: 'it ships' }],
      docs: ['libs/a/README.md'],
    },
  ],
  scope: { includes: [], leavesOut: [] },
  design: {
    ...{ overview: 'A.', requirements: [], components: [] },
    ...{ interfaces: [], risks: [], leftOut: [] },
  },
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: true,
};

/** A plan its owner accepted, with the one leaf `010`. */
function acceptedPlan(): Built {
  const digest = acceptedForm2Digest({
    ...{ plan: work, points: [], replaces: [], reshaped: false, size: 'normal' },
  });
  return {
    ...{ schema: 'puni.plan/7', revision: 1, replaces: [], reshaped: false, size: 'normal' },
    run: {
      id: 'r',
      workflow: 'plan',
      definitionDigest: 'd'.repeat(64),
      startedAt: at,
      endedAt: at,
    },
    settings: {},
    rounds: [
      {
        ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
        ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64) },
        made: { kind: 'handedOut' },
        refusals: [],
      },
    ],
    ...{ reviews: [{ digest, verdict: 'accept', by: owner, at }], points: [], confidence: 100 },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    ...{ outcome: 'accepted', acceptance: { kind: 'owner', digest, by: owner }, plan: work },
  };
}

/** A record holding `held` in its puni-data block. */
const dataRecord = (held: object) =>
  `---\ntitle: A\n---\n\n# A\n\n\`\`\`json puni-data\n${JSON.stringify(held, null, 2)}\n\`\`\`\n`;

/** The build report of {@link acceptedPlan} at `abcdef1`, citing its final review as `cited`. */
const reportCiting = (cited: string) =>
  dataRecord({
    schema: 'puni.assessment/4',
    plan: { path: planPath, digest: buildDigest(acceptedPlan()) },
    gate: { revision: 'abcdef1', passed: true },
    run: { id: 'run-2', workflow: 'build', definitionDigest: 'e'.repeat(64), startedAt: at },
    review: { record: cited },
    leaves: [
      {
        ...{ number: '010', commits: ['abcdef0'], tests: ['libs/a/a.test.ts'] },
        ...{ docs: ['libs/a/README.md'], scores: [90], points: [], docsNone: [] },
      },
    ],
  });

/** A final review of `abcdef1` by the plan's template that a review run filed, with no finding. */
const finalReviewText = () =>
  `---\ncommit: abcdef1\n---\n\n${formatReviewBody({
    ...{ subject: 'abcdef1', instruction: 'Review it.', runs: [0], maxRuns: 1 },
    criteria: [{ id: 'clear', goal: 'Clear code.' }],
    template: { id: 'code-quality', version: '1' },
    run: { id: 'run-1', workflow: 'review', definitionDigest: 'e'.repeat(64), startedAt: at },
    stop: 'run-limit',
    findings: [],
  })}\n`;

/** The publication code over a records default branch that holds `committed`, by path. */
function publicationOver(committed: Readonly<Record<string, string>>) {
  const memory = createMemoryHost({}, { repositories: { [root]: { committed } } });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule])
      .withServices(memory.services)
      .buildContainer(),
  );
  const checkoutFiles = container.resolve('checkoutFiles');
  const needs = {
    checkoutFiles,
    recordsCatalog: container.resolve('recordsCatalog'),
    remoteRecords: {
      read: (records: string, work: (files: ReturnType<typeof checkoutFiles.open>) => unknown) =>
        work(checkoutFiles.open(records, 'system-records')),
    },
  } as unknown as PuniBuildHostRequirements;
  return buildReportPublication(needs);
}

const digest = buildDigest(acceptedPlan());

test('[p20] a filed report is found though it cites its review in a directory that is no kind directory', () => {
  const publication = publicationOver({
    [planPath]: dataRecord(acceptedPlan()),
    [reportPath]: reportCiting(`bur/reviews/${posix.basename(reviewPath)}`),
    [reviewPath]: finalReviewText(),
  });

  const found = publication.publishedReport(root, planPath, digest);

  expect(found).toMatchObject({ path: reportPath, plan: planPath, review: reviewPath });
  expect(publication.reviewIsPublished(root, `bur/reviews/${posix.basename(reviewPath)}`)).toBe(
    true,
  );
});

test('[p20] a finding that shares the cited file name does not change which review resolves', () => {
  const finding = `bur/findings/020-confirmed/${posix.basename(reviewPath)}`;
  const publication = publicationOver({
    [planPath]: dataRecord(acceptedPlan()),
    [reportPath]: reportCiting(reviewPath),
    [reviewPath]: finalReviewText(),
    [finding]: '---\ntitle: A finding\n---\n\nNot a review.\n',
  });

  const found = publication.publishedReport(root, planPath, digest);

  expect(found).toMatchObject({ path: reportPath, review: reviewPath });
});

test('[p20] a cited review whose file name two final reviews have fails the build step, naming both', () => {
  const twin = reviewPath.replace('020-confirmed', '040-completed');
  const publication = publicationOver({
    [planPath]: dataRecord(acceptedPlan()),
    [reportPath]: reportCiting(reviewPath),
    [reviewPath]: finalReviewText(),
    [twin]: finalReviewText(),
  });

  const reason = `${reportPath}: the final review ${reviewPath} is ambiguous: ${reviewPath} and ${twin} both have its file name`;

  throws(
    () => publication.publishedReport(root, planPath, digest),
    (error) => error instanceof Error && error.message.includes(reason),
  );
});
