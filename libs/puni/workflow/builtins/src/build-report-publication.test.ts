import { planSettings, planningModule } from '@puni-monorepo/shared-planning';
import { envKey, sha256 } from '@puni-monorepo/shared-workflow';
import { describe, expect, test } from 'bun:test';
import { ok, rejects, throws } from 'node:assert/strict';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { acceptedForm2Digest, buildDigest } from '@puni-monorepo/shared-plan';
import {
  formatRecordPoints,
  formatReviewBody,
  type PuniBuildReport,
  type PuniPlanForm2,
  recordsModule,
} from '@puni-monorepo/shared-records';
import { closeAfterEach, createMemoryHost, testEnv } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { posix } from 'node:path';
import { buildWorkflow } from './build';
import { createBuildHost, type PuniBuildHostRequirements } from './build-host';
import { buildReportPublication } from './build-report-publication';

const track = closeAfterEach();
type Built = Extract<PuniPlanForm2, { plan: unknown }>;
const owner = { kind: 'person', id: 'owner' } as const;
const at = '2031-04-07T00:00:00Z';
const root = '/records';
const planPath = 'nav/plans/040-completed/2031-04-07-ship-it.md';
const reportPath = 'bur/assessments/040-completed/2031-04-08-build-of-ship-it.md';
const inProgress = planPath.replace('040-completed', '030-in-progress');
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
const reportCiting = (cited: string, version: 3 | 4 = 4) =>
  dataRecord({
    schema: 'puni.assessment/' + String(version),
    plan: { path: planPath, digest: buildDigest(acceptedPlan()) },
    gate: { revision: 'abcdef1', passed: true },
    run: { id: 'run-2', workflow: 'build', definitionDigest: 'e'.repeat(64), startedAt: at },
    review: { record: cited },
    leaves: [
      {
        ...{ number: '010', commits: ['abcdef0'], tests: ['libs/a/a.test.ts'] },
        ...{
          docs: ['libs/a/README.md'],
          scores: [version === 3 ? 0.9 : 90],
          points: [],
          docsNone: [],
        },
      },
    ],
  });

/** A final review of `abcdef1` by the plan's template that a review run filed, with no finding. */
const finalReviewText = (proving?: string) => {
  const revision = proving ?? 'abcdef1';
  const review = {
    ...{ subject: revision, instruction: 'Review it.', runs: [0], maxRuns: 1 },
    criteria: [{ id: 'clear', goal: 'Clear code.' }],
    template: { id: 'code-quality', version: '1' },
    run: { id: 'run-1', workflow: 'review', definitionDigest: 'e'.repeat(64), startedAt: at },
    stop: 'run-limit' as const,
    findings: [],
  };
  const body = formatReviewBody(
    review,
    proving ? { points: [], mark: 'bug-proofs', commit: proving } : undefined,
  );
  return `---\ncommit: ${revision}\n---\n\n${body}\n\n${formatRecordPoints([])}\n`;
};

/** The publication code over a records default branch that holds `committed`, by path. */
function servicesOver(committed: Readonly<Record<string, string>>) {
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
  return needs;
}

const publicationOver = (committed: Readonly<Record<string, string>>) =>
  buildReportPublication(servicesOver(committed));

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

describe('[p20] Published handoffs', () => {
  test('Historical reports version 3 and 4', () => {
    for (const version of [3, 4] as const) {
      const records = publicationOver({
        [planPath]: dataRecord(acceptedPlan()),
        [reportPath]: reportCiting(reviewPath, version),
        [reviewPath]: finalReviewText(),
      });
      const found = records.publishedReport(root, planPath, digest);
      expect(found?.document.schema).toBe(
        version === 3 ? 'puni.assessment/3' : 'puni.assessment/4',
      );
      expect(found?.document).not.toHaveProperty('deliveries');
      expect(found?.document).not.toHaveProperty('authority');
      expect(found?.document.review).not.toHaveProperty('revision');
    }
  });

  const proving = 'f'.repeat(40);
  const repository = 'Prosperous-Unification/puni-01';
  const authority = 'fixture/decision.md#S2';
  const preset = 'nav/settings/plan/default.json';

  function sourceHandoff(options?: { merge: 'personal' }) {
    const mergeDecision = options && {
      by: 'puni' as const,
      round: 'S1',
      words: 'Merge after the required checks pass.',
    };

    const presetText = JSON.stringify({
      schemaVersion: 2,
      owner: {
        sourceMergeGrant: {
          repository,
          target: 'main',
          scope: 'routine-source-delivery',
          ownerDecisionRef: authority,
        },
      },
    });
    const memory = createMemoryHost(
      {},
      { repositories: { [root]: { committed: { [preset]: presetText } } } },
    );
    const git = memory.services.git();
    const head = git.readFullHead(root);
    ok('text' in head);
    const settings = track(
      DiBag.createBuilder()
        .withInstalledModules([planningModule])
        .withServices({ git: () => git })
        .buildContainer(),
    )
      .resolve('planningSettings')
      .resolve({ root, commit: head.text, definition: planSettings, settings: preset });
    const [leaf] = work.workItems;
    ok(leaf);
    const leaves = ['010', '020'].map((number) => ({ ...leaf, number }));
    const plan = {
      ...acceptedPlan(),
      schema: 'puni.plan/9' as const,
      settings,
      ...(mergeDecision && { mergeDecision }),
      deliveryTarget: { repository, branch: 'main' },
      plan: { ...work, workItems: leaves },
      stops: [],
      discoveryAttempts: 0,
      agentAttempts: 0,
    };
    const acceptedDigest = acceptedForm2Digest(plan);
    const document = {
      ...plan,
      outcome: 'accepted' as const,
      acceptedDigest,
      acceptance: { kind: 'owner' as const, by: owner, digest: acceptedDigest },
      reviews: [{ digest: acceptedDigest, by: owner, at, verdict: 'accept' as const }],
    };
    const deliveries = leaves.map(({ number }, index) => {
      const sha = (offset: number) => (index * 4 + offset).toString(16).repeat(40);
      return {
        number,
        pull: `https://github.com/${repository}/pull/${String(index + 1)}`,
        branch: 'leaf-' + number,
        base: sha(0),
        candidate: sha(1),
        checkedHead: sha(2),
        merged: sha(3),
        checks: [
          {
            state: 'SUCCESS',
            name: 'gate-' + number,
            outcome: 'pass' as const,
            link: 'https://example.org/check/' + number,
          },
        ],
      };
    });
    const report = {
      schema: 'puni.assessment/6',
      plan: { path: inProgress, digest: acceptedDigest },
      run: { id: 'r', workflow: 'build', definitionDigest: 'e'.repeat(64), startedAt: at },
      target: document.deliveryTarget,
      authority: mergeDecision ? 'personal reply S1' : authority,
      decisions: [
        `Plan settings ${preset} at ${head.text} (digest ${settings.digest})`,
        'Standing grant — ' + authority,
        ...(mergeDecision ? ['Personal merge instruction S1 — ' + mergeDecision.words] : []),
      ],
      followUp: [],
      review: { record: reviewPath, revision: proving, findings: [] },
      gate: { revision: proving, passed: true },
      leaves: deliveries.map(({ number, merged }) => ({
        number,
        commits: [merged],
        tests: ['libs/a/a.test.ts'],
        docs: ['libs/a/README.md'],
        scores: [90],
        points: [],
        docsNone: [],
      })),
      deliveries,
    } as const satisfies PuniBuildReport;
    const contents = {
      [planPath]: dataRecord(document),
      [reportPath]: dataRecord(report),
      [reviewPath]: finalReviewText(proving),
    };
    return { report, contents, document, presetText };
  }

  test('Distinct head, merge and proving revisions', () => {
    const { report, contents } = sourceHandoff({ merge: 'personal' });
    const found = publicationOver(contents).publishedReport(root, planPath, report.plan.digest);
    expect(found?.document).toEqual(report);
    const answer = found?.answer;
    ok(answer && typeof answer === 'object');
    for (const { number, pull, checkedHead, merged, candidate, checks } of report.deliveries) {
      const section = answer.handoff.split('### Leaf ' + number)[1]?.split('###')[0];
      for (const value of [
        pull,
        candidate,
        checkedHead,
        merged,
        ...checks.map(({ name, outcome }) => name + ' — ' + outcome),
      ])
        expect(section).toContain(value);
    }
    for (const value of [
      proving,
      reviewPath,
      preset,
      authority,
      'personal reply S1',
      'Merge after the required checks pass.',
    ])
      expect(answer.handoff).toContain(value);
  });

  test('Publication interrupted after merge', async () => {
    const { report, contents, document, presetText } = sourceHandoff();
    const local = servicesOver(contents);
    const empty = servicesOver({});
    const journal = '/journal';
    const env = testEnv('/source', { run: { ...report.run, runId: report.run.id } });
    const saved = new Map<string, string>();
    const receiptPath = (number: string) =>
      posix.join(journal, report.plan.digest, 'checked', number + '.json');
    for (const { merged, ...checked } of report.deliveries) {
      expect(merged).not.toBe(checked.checkedHead);
      saved.set(receiptPath(checked.number), JSON.stringify(checked));
    }
    let tip = proving;
    let reportedMerge: string | undefined;
    let isPublished = false;
    let pushes = 0;
    const verified: string[] = [];
    const host = createBuildHost({
      ...local,
      judgeBuildable: () => [],
      checkoutRegistry: {
        locate: () => ({ registry: { rulesVersion: 1 } }),
        resolve: () => ({ root, type: 'system-records' }),
      },
      remoteRecords: {
        read: <T>(at: string, see: (files: ReturnType<typeof local.checkoutFiles.open>) => T) =>
          (isPublished ? local : empty).remoteRecords.read(at, see),
      },
      git: {
        readText: (path: string) => saved.get(path),
        writeText: (path: string, text: string) => saved.set(path, text),
        readRecordAddition: <T>(
          _at: string,
          _path: string,
          read: (checkout: string, commit: string) => T,
        ) => Promise.resolve(read(root, 'abcdef9')),
        fetchTip: () => Promise.resolve(tip),
        pullRequestEnd: (_at: string, branch: string) =>
          Promise.resolve({
            merged: reportedMerge ?? report.deliveries.find((one) => one.branch === branch)?.merged,
          }),
        checkLandedRevision: (
          _at: string,
          receipt: (typeof report.deliveries)[number],
          revision: string,
          base: string,
        ) => {
          expect(report.deliveries).toContainEqual(receipt);
          expect(revision).toBe(proving);
          verified.push(base);
        },
      },
      recordsGit: {
        readCommittedText: () => ({ text: presetText }),
        readRemoteDestinations: () => {
          const urls = [sha256('https://github.com/' + repository)];
          return { fetch: urls, push: urls };
        },
        fetchDefaultBranch: () => ({ branch: 'main', commit: 'abcdef8' }),
        listCommitPaths: () => ({
          parents: ['abcdef8'],
          paths: [inProgress, planPath, reportPath],
        }),
        pushCommit: () => {
          pushes++;
          if (pushes === 1) return { failure: 'fixture publication interruption' };
          isPublished = true;
          return { pushed: true };
        },
      },
    } as unknown as PuniBuildHostRequirements);
    await rejects(
      host.complete(planPath, report, env, journal),
      /fixture publication interruption/u,
    );
    tip = 'a'.repeat(40);
    const resume = () => host.publishSavedReport(planPath, report.plan.digest, env, journal);
    const [first] = report.deliveries;
    ok(first);
    const path = receiptPath(first.number);
    const original = saved.get(path);
    ok(original);
    saved.set(path, original.replace(first.checkedHead, tip));
    await rejects(resume(), /contradict/u);
    expect(pushes).toBe(1);
    saved.set(path, original.replace('gate-' + first.number, 'different-check'));
    await rejects(resume(), /check outcomes contradict/u);
    saved.set(path, original);
    const receiptFile = posix.join(journal, report.plan.digest, 'publication.json');
    const pending = saved.get(receiptFile);
    ok(pending);
    expect(JSON.parse(pending)).toMatchObject({ status: 'pending' });
    saved.set(receiptFile, pending.replace(report.authority, 'fixture/other.md#S9'));
    await rejects(resume(), /authority/u);
    saved.set(receiptFile, pending);
    reportedMerge = tip;
    await rejects(resume(), /landed revision.*contradicts/u);
    expect(pushes).toBe(1);
    reportedMerge = undefined;
    // On workflow next, the report task sees the completed plan. Its checkpoint still names the claim.
    const task = buildWorkflow.build({ build: host }).nodes['report'] as unknown as {
      runnable: {
        invoke(state: unknown, config: object): Promise<{ filed: string; handoff: string }>;
      };
    };
    const answer = await task.runnable.invoke(
      {
        plan: { ...report.plan, acceptedDigest: document.acceptedDigest },
        puniInputs: { journal },
        reviewed: report.review,
        revision: proving,
        deliveries: report.deliveries,
        taken: report.leaves,
      },
      { configurable: { [envKey]: env } },
    );
    expect(verified).toEqual([proving, proving, tip, tip]);
    expect(answer).toMatchObject({ filed: reportPath });
    expect(answer.handoff).toContain(first.merged);
    expect(answer.handoff).not.toContain(tip);
    expect(await resume()).toEqual({ filed: answer.filed, handoff: answer.handoff });
    expect(pushes).toBe(2);
  });
});
