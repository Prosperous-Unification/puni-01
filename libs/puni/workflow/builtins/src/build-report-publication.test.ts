import { planSettings, planningModule } from '@puni-monorepo/shared-planning';
import { envKey, sha256 } from '@puni-monorepo/shared-workflow';
import { describe, expect, test } from 'bun:test';
import { ok, rejects, throws } from 'node:assert/strict';
import { checkoutModule, recordNameOf, recordPlaceOf } from '@puni-monorepo/shared-checkout';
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
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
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

const buildRun = 'run-build';

/** A final review of `abcdef1` by the plan's template, with the bug-proofs line a build requires. */
const provingReviewText = () =>
  `---\ncommit: abcdef1\n---\n\n${formatReviewBody(
    {
      ...{ subject: 'abcdef1', instruction: 'Review it.', runs: [0], maxRuns: 1 },
      criteria: [{ id: 'clear', goal: 'Clear code.' }],
      template: { id: 'code-quality', version: '1' },
      run: { id: 'run-1', workflow: 'review', definitionDigest: 'e'.repeat(64), startedAt: at },
      stop: 'run-limit',
      findings: [],
    },
    { points: [], mark: 'bug-proofs', commit: 'abcdef1' },
  )}\n\n${formatRecordPoints([])}`;

/** The build report of {@link acceptedPlan} the build run {@link buildRun} files. */
const builtReport = {
  schema: 'puni.assessment/4',
  plan: { path: planPath, digest },
  gate: { revision: 'abcdef1', passed: true },
  run: { id: buildRun, workflow: 'build', definitionDigest: 'e'.repeat(64), startedAt: at },
  review: { record: reviewPath },
  leaves: [
    {
      ...{ number: '010', commits: ['abcdef0'], tests: ['libs/a/a.test.ts'] },
      ...{ docs: ['libs/a/README.md'], scores: [90], points: [], docsNone: [] },
    },
  ],
} as const;

interface MadeCommit {
  readonly paths: readonly string[];
  readonly message: string;
  /** The run the commit was asked to name; Git's adapter writes it as the `Puni-Run` trailer. */
  readonly publication: unknown;
}

/** A records checkout held as text by path, which `listed` reads as the catalog would. */
function heldFiles(held: Readonly<Record<string, string>>) {
  const texts = new Map(Object.entries(held));
  return {
    root,
    texts,
    readText: (path: string) => {
      const text = texts.get(path);
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    describe: (path: string) => (texts.has(path) ? 'file' : 'absent'),
    exists: (path: string) => texts.has(path),
    readHeadCommit: () => 'f'.repeat(40),
    write: (path: string, text: string) => {
      texts.set(path, text);
    },
  };
}

type HeldFiles = ReturnType<typeof heldFiles>;

function listed(files: HeldFiles) {
  return [...files.texts.keys()].flatMap((path) => {
    const kind = recordPlaceOf(path)?.kind;
    return kind === undefined ? [] : [{ kind, path, name: recordNameOf(path) }];
  });
}

/**
 * A build host over a local records checkout holding `local` and a records remote that holds
 * nothing of the build until a push lands; every commit it makes is kept in `commits`.
 */
function hostOver(local: Readonly<Record<string, string>>) {
  const files = heldFiles(local);
  const remote = heldFiles({});
  const commits: MadeCommit[] = [];
  let pushed = false;
  const needs = {
    checkoutRegistry: {
      locate: () => ({ registry: { rulesVersion: 1 } }),
      resolve: (_found: unknown, type: string) => ({ root, type }),
    },
    checkoutFiles: { open: () => files },
    recordsCatalog: {
      list: listed,
      locate: (checkout: HeldFiles, path: string) =>
        listed(checkout).find((record) => record.path === path),
      file: (checkout: HeldFiles, request: { title: string; body: string }) => {
        checkout.write(reportPath, `---\ntitle: ${request.title}\n---\n\n${request.body}`);
        return reportPath;
      },
      changeStatus: (checkout: HeldFiles, change: { record: string; status: string }) => {
        const from = change.record;
        const to = from.replace(/\/0\d0-[a-z-]+\//u, `/${change.status}/`);
        checkout.write(to, checkout.readText(from));
        checkout.texts.delete(from);
        return { from, path: to };
      },
    },
    remoteRecords: {
      read: (_records: string, see: (checkout: HeldFiles) => unknown) =>
        see(pushed ? files : remote),
    },
    git: {
      commit: (
        _records: string,
        paths: readonly string[],
        message: string,
        publication?: unknown,
      ) => {
        commits.push({ paths: [...paths], message, publication });
        return Promise.resolve();
      },
      push: () => Promise.resolve(),
      readRecordAddition: (
        _records: string,
        _path: string,
        read: (checkout: string, commit: string) => unknown,
      ) => Promise.resolve(commits.length === 0 ? undefined : read(root, 'c'.repeat(40))),
    },
    recordsGit: {
      readRemoteDestinations: () => ({ fetch: ['https://records'], push: ['https://records'] }),
      fetchDefaultBranch: () => ({ branch: 'main', commit: 'b'.repeat(40) }),
      fastForward: () => ({ changed: true }),
      listCommitPaths: () => ({ parents: ['b'.repeat(40)], paths: commits.at(-1)?.paths ?? [] }),
      pushCommit: () => {
        pushed = true;
        return { pushed: true };
      },
    },
  } as unknown as PuniBuildHostRequirements;
  return { host: createBuildHost(needs), commits };
}

const runEnv = testEnv('/work', {
  run: { runId: buildRun, workflow: 'build', startedAt: at },
});

describe('[p20] a build publishes its records under its run', () => {
  test("a build's status move is published as a commit naming its run", async () => {
    const confirmed = planPath.replace('040-completed', '020-confirmed');
    const { host, commits } = hostOver({ [confirmed]: dataRecord(acceptedPlan()) });

    const moved = await host.moveTo(confirmed, '030-in-progress', runEnv);

    expect(commits.map(({ publication }) => publication)).toEqual([{ run: buildRun }]);
    expect(commits.map(({ message }) => message)).toEqual([
      `Move ${inProgress} to 030-in-progress`,
    ]);
    expect(moved).toBe(inProgress);
    expect(commits[0]?.paths).toEqual([confirmed, inProgress]);
  });

  test('the completed plan, its report and its final review are published as one commit naming the run, at first and on a retry', async () => {
    const completion = `File ${reportPath}, and complete ${planPath}`;
    const first = hostOver({
      [inProgress]: dataRecord(acceptedPlan()),
      [reviewPath]: provingReviewText(),
    });

    const filed = await first.host.complete(inProgress, builtReport, runEnv);

    expect(first.commits.map(({ publication }) => publication)).toEqual([{ run: buildRun }]);
    expect(first.commits.map(({ message }) => message)).toEqual([completion]);
    expect(filed).toBe(reportPath);
    expect(first.commits[0]?.paths).toEqual([reportPath, inProgress, planPath, reviewPath]);

    const retried = hostOver({
      [planPath]: dataRecord(acceptedPlan()),
      [reportPath]: dataRecord(builtReport),
      [reviewPath]: provingReviewText(),
    });

    const refiled = await retried.host.complete(planPath, builtReport, runEnv);

    expect(retried.commits.map(({ publication }) => publication)).toEqual([{ run: buildRun }]);
    expect(retried.commits.map(({ message }) => message)).toEqual([completion]);
    expect(refiled).toBe(reportPath);
    expect(retried.commits[0]?.paths).toEqual([reportPath, inProgress, planPath, reviewPath]);
  });
});

/** The revision whose CLI starts the handed-over run: the last before runs were named on publication. */
const earlierCli = 'bce45bde778dc3ec10101a8f773e8dbc71eddda4';

/** How long one child of the handoff fixture (a CLI call or a composing script) may take. */
const childTimeoutMs = 240_000;

/** The name the composed services give the record check, which the observer reads off each result. */
const recordCheckService = 'burokrat record check';

/** What the pinned checker says of a Findings entry with no `### ID` heading. */
const missingFindingHeading = 'each Findings entry must have a ### ID heading';

/** What a fixture's processes run with: the caller's git configuration and repository left out. */
function fixtureEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^GIT_(CONFIG|DIR$|WORK_TREE$|INDEX_FILE$|COMMON_DIR$)/u.test(key))
      env[key] = value;
  }
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
}

/** Runs `argv` in `cwd` under {@link fixtureEnv}; a failure names the command and what it said. */
function runIn(cwd: string, argv: readonly string[]) {
  const child = Bun.spawnSync([...argv], {
    cwd,
    env: fixtureEnv(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

function gitIn(cwd: string, ...args: string[]): string {
  const run = runIn(cwd, ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  if (run.code !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr}`);
  return run.stdout.trim();
}

/**
 * Runs one child of the handoff fixture under {@link fixtureEnv} and {@link childTimeoutMs}, writing
 * what it says to files of its own under `scratch`, and returns its JSON output; output that is no
 * JSON fails, naming the command, its exit and what it wrote.
 */
function childJsonOf(scratch: string, cwd: string, argv: readonly string[]): unknown {
  const files = mkdtempSync(join(scratch, 'child-'));
  const stdout = join(files, 'stdout');
  const stderr = join(files, 'stderr');
  const child = Bun.spawnSync([...argv], {
    cwd,
    env: fixtureEnv(),
    stdout: Bun.file(stdout),
    stderr: Bun.file(stderr),
    timeout: childTimeoutMs,
  });
  const said = readFileSync(stdout, 'utf8');
  try {
    return JSON.parse(said) as unknown;
  } catch {
    throw new Error(
      `${argv.join(' ')} exited ${String(child.exitCode)} (${String(child.signalCode)}): ${said}${readFileSync(stderr, 'utf8')}`,
    );
  }
}

/**
 * A repository workflow for the earlier CLI that blocks until `gate` exists, then checks its review
 * record with that CLI's own `checkSavedRecord` over the services the earlier checkout composes:
 * its container, host and SDK, with the container's git and remoteRecords. Its record check is
 * wrapped only to note each commit it is given, the service that answered and how many findings
 * block, in `<gate>.checks`, and returns that service's result unchanged.
 */
function handoffWorkflow(earlier: string): string {
  const at = (path: string) => JSON.stringify(join(earlier, path));
  return [
    "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
    "import { Annotation, END, START, StateGraph, puniChannels, createTask, blockTask } from '@puni-01/puni/workflow';",
    `import { createPuniContainer, puniHostOf } from ${at('apps/puni/cli/src/composition.ts')};`,
    `import { createPuniSdk } from ${at('apps/puni/cli/src/sdk.ts')};`,
    `import { checkSavedRecord, recordsRepository } from ${at('libs/puni/workflow/builtins/src/record-publication.ts')};`,
    'const kept = () => Annotation({ reducer: (_, next) => next, default: () => undefined });',
    'const State = Annotation.Root({ ...puniChannels, filed: kept(), recordText: kept(), candidate: kept() });',
    'export default {',
    "  name: 'handoff',",
    "  description: 'Check a review record with the composed checker and hand the checked candidate over.',",
    "  inputs: { gate: { description: 'A file whose presence lets it go on.' }, template: { description: 'The record.' }, path: { description: 'Where it is filed.' }, records: { description: 'The records checkout.' } },",
    '  build: () =>',
    '    new StateGraph(State)',
    "      .addNode(...createTask('wait', { run: (state) => existsSync(state.puniInputs.gate) ? Promise.resolve({}) : blockTask('the gate is closed') }))",
    "      .addNode(...createTask('check', { run: async (state, env) => {",
    '        const container = createPuniContainer();',
    '        try {',
    '          const core = createPuniSdk(puniHostOf(container));',
    '          const check = async (call) => {',
    '            const result = await core.burokrat.record.check(call);',
    '            appendFileSync(`${state.puniInputs.gate}.checks`, `${JSON.stringify({ commit: call.input.commit, service: result.meta.service, blocks: result.output.blocks.length })}\\n`);',
    '            return result;',
    '          };',
    '          const puni = {',
    '            ...core,',
    "            git: container.resolve('git'),",
    "            remoteRecords: container.resolve('remoteRecords'),",
    '            burokrat: { ...core.burokrat, record: { ...core.burokrat.record, check } },',
    '          };',
    '          const repository = recordsRepository(puni, state.puniInputs.records);',
    "          const recordText = readFileSync(state.puniInputs.template, 'utf8').replaceAll('RUN-ID', env.run.runId).replaceAll('2000-01-01T00:00:00Z', env.run.startedAt);",
    '          const filed = { path: state.puniInputs.path };',
    '          const { candidate } = await checkSavedRecord(puni, { filed, recordText, repository }, env);',
    '          return { filed, recordText, candidate };',
    '        } finally {',
    '          await container.close();',
    '        }',
    '      } }))',
    "      .addEdge(START, 'wait')",
    "      .addEdge('wait', 'check')",
    "      .addEdge('check', END),",
    '};',
    '',
  ].join('\n');
}

/**
 * A script that builds the earlier checkout's own governed pair (a state and a records checkout,
 * each with a bare local remote its registry URL is rewritten to) under `scratch`, with the
 * workflow at `workflow` in the state checkout, and prints the pair's directory.
 */
function pairScript(earlier: string, scratch: string, workflow: string): string {
  return [
    "import { mkdtempSync, readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    `import { buildPairTemplate } from ${JSON.stringify(join(earlier, 'apps/puni/cli/src/governed-pair.test-host.ts'))};`,
    `const scratch = ${JSON.stringify(scratch)};`,
    `const workflow = readFileSync(${JSON.stringify(workflow)}, 'utf8');`,
    "const pair = buildPairTemplate({ createDirectory: (prefix) => mkdtempSync(join(scratch, prefix)) }, 6, { state: { 'puni-workflows/handoff.ts': workflow } });",
    'console.log(JSON.stringify(pair));',
    '',
  ].join('\n');
}

/**
 * A script that hands the earlier run's checked result, read from `handed`, to this checkout's
 * `publishCheckedRecord` over the services this checkout composes, its record check wrapped only to
 * note each commit it is given, and prints those notes.
 */
function publisherScript(repository: string, handed: string): string {
  const at = (path: string) => JSON.stringify(join(repository, path));
  return [
    "import { readFileSync } from 'node:fs';",
    `import { createPuniContainer, puniHostOf } from ${at('apps/puni/cli/src/composition.ts')};`,
    `import { createPuniSdk } from ${at('apps/puni/cli/src/sdk.ts')};`,
    `import { publishCheckedRecord } from ${at('libs/puni/workflow/builtins/src/record-publication.ts')};`,
    `import { testEnv } from ${at('libs/puni/shared/testing/src/index.ts')};`,
    `const { state, runId, startedAt, outputs } = JSON.parse(readFileSync(${JSON.stringify(handed)}, 'utf8'));`,
    'const container = createPuniContainer();',
    'const checked = [];',
    'try {',
    '  const core = createPuniSdk(puniHostOf(container));',
    '  const check = async (call) => {',
    '    const result = await core.burokrat.record.check(call);',
    '    checked.push({ commit: call.input.commit, service: result.meta.service, blocks: result.output.blocks.length });',
    '    return result;',
    '  };',
    '  const puni = {',
    '    ...core,',
    "    git: container.resolve('git'),",
    "    remoteRecords: container.resolve('remoteRecords'),",
    '    burokrat: { ...core.burokrat, record: { ...core.burokrat.record, check } },',
    '  };',
    "  const env = testEnv(state, { run: { runId, workflow: 'handoff', startedAt } });",
    '  const { filed, recordText, candidate } = outputs;',
    '  await publishCheckedRecord(puni, { filed, recordText, repository: candidate.repository, candidate }, env);',
    '} finally {',
    '  await container.close();',
    '}',
    'console.log(JSON.stringify({ checked }));',
    '',
  ].join('\n');
}

/** A code-quality review of `abcdef1` with no findings, its run filled in by the run that files it. */
const handedReview = `---\ncommit: abcdef1\n---\n\n${formatReviewBody({
  ...{ subject: 'abcdef1', instruction: 'Review it.', runs: [0], maxRuns: 1 },
  criteria: [{ id: 'clear', goal: 'Clear code.' }],
  template: { id: 'code-quality', version: '1' },
  run: {
    ...{ id: 'RUN-ID', workflow: 'handoff', definitionDigest: 'e'.repeat(64) },
    startedAt: '2000-01-01T00:00:00Z',
  },
  stop: 'run-limit',
  findings: [],
})}\n`;

/** One commit the record check was given, with the service that answered and its blocking count. */
interface ObservedCheck {
  readonly commit: string;
  readonly service: string;
  readonly blocks: number;
}

describe('[p20] an earlier CLI hands its run over to the current publisher', () => {
  test('a run resumed with its pinned earlier CLI hands its checked result to the current publisher under its own run id', () => {
    const repository = gitIn(import.meta.dir, 'rev-parse', '--show-toplevel');
    if (runIn(repository, ['git', 'cat-file', '-e', `${earlierCli}^{commit}`]).code !== 0) {
      throw new Error(`the history of ${repository} lacks ${earlierCli}, whose CLI starts the run`);
    }
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'puni-handoff-')));
    const earlier = join(scratch, 'earlier');
    try {
      gitIn(
        repository,
        '-c',
        'core.hooksPath=/dev/null',
        'worktree',
        'add',
        '-q',
        '--detach',
        earlier,
        earlierCli,
      );
      const lockfile = (root: string) => readFileSync(join(root, 'bun.lock'), 'utf8');
      if (lockfile(earlier) !== lockfile(repository)) {
        const installed = runIn(earlier, [
          'bun',
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
        ]);
        if (installed.code !== 0)
          throw new Error(`bun install at ${earlierCli}: ${installed.stderr}`);
      } else if (!existsSync(join(earlier, 'node_modules'))) {
        symlinkSync(join(repository, 'node_modules'), join(earlier, 'node_modules'));
      }

      const workflow = join(scratch, 'handoff.ts');
      writeFileSync(workflow, handoffWorkflow(earlier));
      const pairing = join(scratch, 'pair.ts');
      writeFileSync(pairing, pairScript(earlier, scratch, workflow));
      const pair = childJsonOf(scratch, earlier, ['bun', pairing]) as string;
      const state = join(pair, 'demo');
      const records = join(pair, 'demo-records');
      const recordsRemote = join(pair, 'records.git');
      const branch = gitIn(records, 'rev-parse', '--abbrev-ref', 'HEAD');
      const cli = (...args: string[]) =>
        childJsonOf(scratch, state, [
          ...['bun', join(earlier, 'apps/puni/cli/src/entrypoint.ts')],
          ...args,
        ]) as {
          readonly runId: string;
          readonly status: string;
          readonly task?: string;
          readonly reason?: string;
          readonly outputs?: {
            readonly filed: { readonly path: string };
            readonly recordText: string;
            readonly candidate: { readonly commit: string; readonly base: string };
          };
        };
      /** Starts the handoff workflow on `text` filed at `path`, then resumes it once its gate opens. */
      const startAndResume = (label: string, path: string, text: string) => {
        const attempt = mkdtempSync(join(scratch, `${label}-`));
        const template = join(attempt, 'review.md');
        const gate = join(attempt, 'gate');
        const runStore = join(attempt, 'handoff.sqlite');
        writeFileSync(template, text);
        const started = cli(
          ...['workflow', 'run', 'handoff', '--state', runStore],
          ...['--input', `gate=${gate}`, '--input', `template=${template}`],
          ...['--input', `path=${path}`, '--input', `records=${records}`],
        );
        writeFileSync(gate, 'open');
        const resumed = cli('workflow', 'next', '--state', runStore);
        const checks = existsSync(`${gate}.checks`) ? readFileSync(`${gate}.checks`, 'utf8') : '';
        const observed = checks
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as ObservedCheck);
        return { started, resumed, observed };
      };

      const filed = 'bur/assessment-reviews/020-confirmed/2026-12-16-handoff-review.md';
      const valid = startAndResume('valid', filed, handedReview);
      const malformedPath = 'bur/assessment-reviews/020-confirmed/2026-12-16-handoff-malformed.md';
      const malformed = startAndResume(
        'malformed',
        malformedPath,
        handedReview.replace('No findings.', 'A finding without an ID heading.'),
      );

      const { runId } = valid.started;
      const handed = join(scratch, 'handed.json');
      writeFileSync(
        handed,
        JSON.stringify({ state, runId, startedAt: at, outputs: valid.resumed.outputs }),
      );
      const publisher = join(scratch, 'publish.ts');
      writeFileSync(publisher, publisherScript(repository, handed));
      const { checked } = childJsonOf(scratch, repository, ['bun', publisher]) as {
        readonly checked: readonly ObservedCheck[];
      };

      const published = gitIn(recordsRemote, 'rev-parse', branch);
      expect(checked).toEqual([{ commit: published, service: recordCheckService, blocks: 0 }]);
      expect(gitIn(recordsRemote, 'log', '-1', '--format=%B', branch)).toBe(
        `File ${filed}\n\nPuni-Run: ${runId}`,
      );
      expect(valid.resumed.status).toBe('done');
      expect(valid.resumed.runId).toBe(runId);
      const earlierCommit = valid.resumed.outputs?.candidate.commit ?? '';
      expect(valid.observed).toEqual([
        { commit: earlierCommit, service: recordCheckService, blocks: 0 },
      ]);
      expect(gitIn(records, 'log', '-1', '--format=%B', earlierCommit)).toBe(`File ${filed}`);
      expect(published).not.toBe(earlierCommit);

      expect(malformed.resumed.task).toBe('check');
      expect(['blocked', 'failed']).toContain(malformed.resumed.status);
      const [refused] = malformed.observed;
      expect(malformed.observed).toEqual([
        { commit: refused?.commit ?? '', service: recordCheckService, blocks: 2 },
      ]);
      expect(malformed.resumed.reason).toContain(
        `${(refused?.commit ?? '').slice(0, 7)}:${malformedPath} ${missingFindingHeading}`,
      );
      expect(gitIn(recordsRemote, 'log', '--format=%H', branch)).not.toContain(
        refused?.commit ?? '',
      );

      // The pair delivers to its own branch; assess reads `main`, so each remote names it so too.
      for (const [checkout, remote] of [
        [state, join(pair, 'state.git')],
        [records, recordsRemote],
      ] as const) {
        gitIn(remote, 'branch', '-f', 'main', branch);
        gitIn(checkout, 'fetch', '-q', 'origin');
        gitIn(checkout, 'branch', '-f', 'main', 'refs/remotes/origin/main');
      }
      const logs = join(scratch, 'logs');
      mkdirSync(join(logs, 'claude'), { recursive: true });
      mkdirSync(join(logs, 'codex'), { recursive: true });
      const day = 24 * 60 * 60 * 1000;
      const delivered = childJsonOf(scratch, state, [
        ...['bun', join(repository, 'apps/puni/cli/src/entrypoint.ts')],
        ...['burokrat', 'assess', 'outcomes', '--json'],
        ...['--since', new Date(Date.now() - day).toISOString()],
        ...['--until', new Date(Date.now() + day).toISOString()],
        ...['--claude-projects', join(logs, 'claude'), '--codex-sessions', join(logs, 'codex')],
      ]) as {
        readonly deliveries: {
          readonly rows: readonly { readonly commit: string; readonly link: unknown }[];
        };
      };
      expect(delivered.deliveries.rows.find(({ commit }) => commit === published)?.link).toEqual({
        kind: 'linked',
        run: runId,
        workflow: 'handoff',
        evidence: 'run-trailer',
        records: [filed],
      });
    } finally {
      runIn(repository, ['git', 'worktree', 'remove', '--force', earlier]);
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 900_000);
});
