import { getConfig } from '@langchain/langgraph';
import { dispatchContextKey } from './plan-run';
import { basename, join, resolve } from 'node:path';
import * as checkouts from '@puni-monorepo/shared-checkout';
import * as plans from '@puni-monorepo/shared-plan';
import * as records from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { canonicalJson, sha256, isProfileHint } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import type { PuniBuildHost, PuniBuildPlanRecord } from './build';
import { buildLeafReplySchema, buildLeafScoreReplySchema } from './build-replies';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { createJournalClaim, type PuniBuildFiles } from './build-files';
import { PuniPlanUnbuildable, PuniBuildStepFailed } from './failures';
import * as publication from './build-report-publication';
import * as publishing from './record-publication';
import { createLeafJournal, leafEntriesAt, leafExecution, takenLeavesAt } from './leaf-journal';

const { publicationValue: checked, recordsRepository } = publishing;
type Checked = records.PuniCheckedPullRequest;
type Landed = Checked & { merged: string };
type ReadAt<T> = (checkout: string, commit: string) => T;
type PullInput = Readonly<{ base: string; head: string; title: string }>;
type GateResult = Readonly<{ passed: boolean; output: string }>;
type PullEnd = ReturnType<PuniLeafBuildOptions['pullRequestEnd']>;
type CheckResult = { passed: true; checks?: Checked['checks'] } | { failure: string };
type ExpectedPull = Pick<Checked, 'pull' | 'checkedHead'> & { baseBranch: string };

/**
 * Leaf builds bind worktrees to journaled attempts. Recovery passes their recorded PR identity to Git
 * even when the host resolves a new default branch. A fresh journal reads its build preset from
 * the records commit at claim time. First acquisition and same-owner replay share a journal lock.
 * Version 9 passes the accepted endpoint to delivery. Claims require the records default
 * branch at the selected revision, its upstream, and clean paths for the status move.
 * Only an explicit transfer can admit a different store after terminal and receipt verification. Completion checks each captured PR against the forge and proving revision before publishing the handoff.
 * Each records commit, a status move or the completion, names the build's run for `git` to write.
 * Leaf builds supply the immutable Git pair to each affected gate, including moved-base rechecks.
 */
export interface PuniBuildHostRequirements {
  readonly checkoutRegistry: checkouts.PuniRepositoryRegistryResource;
  readonly checkoutFiles: checkouts.PuniCheckoutFilesResource;
  readonly recordsCatalog: records.PuniRecordsCatalog;
  readonly recordsGit: publication.PuniBuildRecordsGit &
    checkouts.PuniRepositoryPairsRequirements['git'];
  readonly remoteRecords: records.PuniRemoteRecords;
  readonly judgeBuildable: (document: PuniBuildPlanRecord['document']) => readonly string[];
  readonly git: PuniBuildFiles &
    Pick<PuniLeafBuildOptions, 'verifiedPullRequestMerge' | 'mergePullRequest'> & {
      pullRequestChecks(
        directory: string,
        head: string,
        commit: string,
        options?: { evidence: 'required' },
      ): Promise<CheckResult | undefined>;
      pullRequestEnd(directory: string, head: string, expected?: ExpectedPull): PullEnd;
      checkLandedRevision(root: string, pr: Landed, proving: string, tip: string): Promise<void>;
      /** Reads the commit that added the completed plan, even after later edits or commits. */
      readRecordAddition<T>(root: string, path: string, read: ReadAt<T>): Promise<T | undefined>;
      push(root: string): Promise<void>;
      baseBranch(root: string): Promise<string>;
      fetchTip(root: string, branch: string): Promise<string>;
      commit: publishing.PuniRunCommit;
      runAt(root: string, revision: string, command: readonly string[]): Promise<GateResult>;
      openPullRequest(directory: string, request: PullInput): Promise<string>;
    };
  readonly leafBuilds: (
    options: PuniLeafBuildOptions &
      Pick<ReturnType<typeof createLeafJournal>, 'execution' | 'bindWorktree'> & {
        readonly acceptedSource?: ReturnType<typeof acceptedSourceOf> &
          Pick<ReturnType<typeof records.handoffJournal>, 'checkedReceipt' | 'saveChecked'>;
      },
  ) => {
    readonly work: Pick<plans.PuniLeafWorkers, 'perform' | 'release'>;
    readonly checks: Omit<plans.PuniLeafBuildPorts['checks'], 'score'>;
    readonly deliveries: plans.PuniLeafDeliveries;
  };
}

const hintOf = (name: string) => (isProfileHint(name) ? name : undefined);

const reviewDispatch = type({
  configurable: {
    [dispatchContextKey]: {
      choice: { profile: 'string', byHint: { 'prove?': 'string' } },
      profiles: { hints: { 'prove?': 'string' } },
    },
  },
});

/**
 * A leaf gate inherits NX_BASE and NX_HEAD from the delivery adapter for this invocation:
 * the candidate pair, or the fetched tip and its tested merge. A candidate may reuse a static
 * task only with a successful matching Nx profile, task report and resolved cache policy.
 * The moved-base gate executes again. The final revision runs the full gate.
 * The delivery adapter retains a JSONL log per gate under delivery-observations in host state.
 * Its gate interval includes installation. Nx rows identify the selected tasks, their measured
 * intervals and cache statuses. The Git diff read by Nx supplies the observed affected range.
 * Only a matching range on the expected tree is comparable. Hosted rows join to the Actions
 * run, attempt and matrix cell for queue and service initialization step times. Compare elapsed
 * intervals separately from summed job time. A forge poll has no task or job execution.
 * The gate-entry marker identifies the active command lease. Time before entry includes wrapper
 * setup and process launch. A missing lease marker supplies no lease measurement.
 *
 * To reproduce the control, apply the single-parent diff of
 * 8003b466e771f166b0b2ca4cdb6639bc7a4e466f to 1e5f7b3f709acaab48cb818ae7338cb1e9e9a153
 * (the parent before selector delivery) with Git's three-way apply. Resolve the adapter import
 * conflict with the parent's ports and selector imports and the patch's checked-environment
 * and gate-command imports. The resulting tree is
 * f2b57f0818a23e86b8ae05c572ffdef48b48000b. Use that tree and parent with author and committer
 * "puni <control@puni.invalid> 0 +0000" and the message "Delivery observation control" plus LF.
 * The pinned commit is de1482a2ccb25b02cceb5289ba91a3da44d451ac.
 * The control.bundle ref refs/controls/030 carries that commit. Its parent-to-control
 * `git diff --full-index --binary` has SHA-256
 * d5a6847978afd73d8245d00eaa7821066445e11d6eb8764fece479e2cc5ffba5.
 * The original containing source in source.bundle is 57a45e966f559d917efa38bebb932262117ea4b0,
 * which has the same parent and tree as 8003b466e771f166b0b2ca4cdb6639bc7a4e466f.
 * To repeat the measured selection, check out the control, set NX_BASE and NX_HEAD to its
 * parent and commit, set PUNI_GATE_BASE and PUNI_GATE_HEAD to the same pair and point
 * PUNI_GATE_OBSERVATIONS outside the checkout. Run
 * `bun scripts/workspace.ts gate gate:build:affected` with the pinned Bun and an empty Nx cache,
 * then repeat with that cache. The retained control.jsonl and warm.jsonl identify every
 * selected task, completion status and interval. pin.json indexes those logs and both trees.
 * Apply the saved control patch to the comparison's provider-only base to match provider versions.
 */
export function gateCommand(scope: 'full' | 'affected' = 'full'): string[] {
  return [
    'bun',
    '-e',
    `const scope = ${JSON.stringify(scope)};
const setupStarted = Date.now(), log = Bun.env.PUNI_GATE_OBSERVATIONS;
const install = Bun.spawnSync(['bun', 'install', '--frozen-lockfile'], { stdout: 'ignore', stderr: 'inherit' });
if (log) require('node:fs').appendFileSync(log, JSON.stringify({ kind: 'install', started: setupStarted, ended: Date.now(), code: install.exitCode }) + '\\n', { mode: 0o600 });
if (install.exitCode !== 0) process.exitCode = install.exitCode ?? 1;
else {
  if (scope === 'affected' && (!Bun.env.NX_BASE || !Bun.env.NX_HEAD)) throw new Error('affected gate requires NX_BASE and NX_HEAD');
  const affected = scope === 'affected' && typeof (await Bun.file('package.json').json()).scripts?.['gate:affected'] === 'string';
  const run = Bun.spawnSync(['bun', 'run', affected ? 'gate:affected' : 'gate'], {
    stdout: 'inherit', stderr: 'inherit',
  });
  process.exitCode = run.exitCode ?? 1;
}`,
  ];
}

const refuseDelivery = (reason: string): never => {
  throw new PuniPlanUnbuildable({ details: { reason } });
};

/** Both Git and the forge must identify the source endpoint accepted at intake. */
function acceptedSourceOf(
  git: Pick<checkouts.PuniRepositoryPairsRequirements['git'], 'readRemoteDestinations'>,
  target: { repository: string; branch: string },
) {
  const { repository } = target;
  const urls = [
    `https://github.com/${repository}`,
    `git@github.com:${repository}`,
    `ssh://git@github.com/${repository}`,
  ];
  const destinations = new Set(urls.flatMap((url) => [sha256(url), sha256(url + '.git')]));
  return {
    checkRemote(directory: string, remote: string, branch: string) {
      const origins = git.readRemoteDestinations(directory, remote);
      if ('failure' in origins) return refuseDelivery(origins.failure);
      const matches = (urls: readonly string[]) =>
        urls.length === 1 && destinations.has(urls[0] ?? '');
      if (branch !== target.branch || !matches(origins.fetch) || !matches(origins.push))
        refuseDelivery('the delivery remote or branch differs from the accepted source target');
    },
    checkPullRequest(pull: string, head: string, commit: string, observed: string) {
      const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/[1-9]\d*$/u;
      const pr: unknown = JSON.parse(observed);
      if (
        url.exec(pull)?.[1] !== target.repository ||
        !checkouts.isRecord(pr) ||
        pr['url'] !== pull ||
        pr['state'] !== 'OPEN' ||
        pr['baseRefName'] !== target.branch ||
        pr['headRefOid'] !== commit ||
        pr['headRefName'] !== head ||
        pr['isCrossRepository'] !== false
      )
        refuseDelivery('the PR differs from the accepted target or checked head');
    },
  };
}

/** Verifies committed source grants when reading plans, binds delivery to the accepted repository, branch and PR leaf paths, and checks
 * claims with a leased push and the completed plan and its source handoff together on the records default branch, replaying a pending publication from its saved evidence. */
export function createBuildHost(needs: PuniBuildHostRequirements): PuniBuildHost {
  const { checkoutRegistry, checkoutFiles, recordsCatalog, git, recordsGit, remoteRecords } = needs;
  const reports = publication.buildReportPublication(needs);
  const recordsOf = (env: PuniServiceCallEnv) => {
    const found = checkoutRegistry.locate(env.workspace.root);
    const { root, type } = checkoutRegistry.resolve(found, 'system-records');
    return { root, files: checkoutFiles.open(root, type), rules: found.registry.rulesVersion };
  };

  const complete = (
    path: string,
    report: records.PuniBuildReport,
    env: PuniServiceCallEnv,
    journal?: string,
    evidence?: { origin: 'completion-commit' },
  ) => {
    const check = (target: Parameters<typeof acceptedSourceOf>[1]) => {
      const accepted = acceptedSourceOf(recordsGit, target);
      accepted.checkRemote(env.workspace.root, 'origin', target.branch);
    };
    return reports.complete(path, report, env, journal, recordsOf(env), check, evidence);
  };
  const readAccepted = (root: string, files: checkouts.PuniCheckoutFiles, path: string) => {
    const file = recordsCatalog.locate(files, path);
    if (file?.kind !== 'plan') return refuseDelivery(path + ' is no plan record');
    const status = checkouts.recordPlaceOf(file.path)?.status;
    if (!status) return refuseDelivery(file.path + ' has no status');
    const text = files.readText(file.path);
    const front = checkouts.parseFrontMatter(text);
    if ('fields' in front && front.fields.some(({ key }) => key === 'superseded-by'))
      return refuseDelivery(file.path + ' has been superseded');
    // Decode the same bytes checked for supersession and compared when moving the plan.
    const snapshot = { ...files, readText: () => text };
    const payload = publication.buildRecordDataOf(snapshot, file.path, 'plan');
    const judged = records.judgePlanForm2(payload);
    if ('problem' in judged)
      return refuseDelivery(`${file.path} holds no plan of form 2: ${judged.problem}`);
    const { document } = judged;
    if (document.outcome !== 'accepted')
      return refuseDelivery(file.path + ' holds no accepted plan');
    if (document.schema === 'puni.plan/9') {
      const problem = plans.judgeForm2Acceptance(document, (commit, path) => {
        const read = needs.recordsGit.readCommittedText(root, commit, path);
        return 'text' in read ? read.text : undefined;
      });
      if (problem !== undefined) return refuseDelivery(problem);
    }
    return { file, status, text, document };
  };
  type ConfirmedPlan = { path: string; text: string; base: string };
  const confirmedPlans = new WeakMap<PuniServiceCallEnv, ConfirmedPlan>();
  return {
    readPlan(path, env) {
      const { root, files } = recordsOf(env);
      const { file, status, text, document } = readAccepted(root, files, path);
      if (status === '020-confirmed') {
        const base = checked(recordsGit.readFullHead(root)).text;
        confirmedPlans.set(env, { path: file.path, text, base });
      }
      const unbuildable = needs.judgeBuildable(document);
      return Promise.resolve({ path: file.path, status, document, unbuildable });
    },
    claim: createJournalClaim({
      git,
      recordsGit,
      recordsRoot: (env) => recordsOf(env).root,
      readLeaves: (path) => leafEntriesAt(git, path),
    }),
    async moveTo(path, status, env) {
      const { root, files: local } = recordsOf(env);
      const selection = confirmedPlans.get(env);
      const run = env.run?.runId ?? refuseDelivery('a build claim requires a run');
      const request = { record: path, status, author: records.authorOf(env) };
      if (status !== '030-in-progress' || (selection && selection.path !== path))
        return refuseDelivery('a claim must move the confirmed plan it just read');
      // Standalone status moves predate pinned plans. Build claims always have a
      // selection and use the same leased push as adoption, including for older records.
      if (!selection) {
        const { file, status: from, document } = readAccepted(root, local, path);
        if (file.path !== path || from !== '020-confirmed' || 'acceptedDigest' in document)
          return refuseDelivery('a claim must move the confirmed plan it just read');
        const problem = plans.judgeForm2Acceptance(document);
        if (problem) return refuseDelivery(problem);
        const moved = recordsCatalog.changeStatus(local, request);
        await publishing.publishStatusMove(git, root, moved, request.status, env);
        return moved.path;
      }
      const repository = recordsRepository({ git: recordsGit }, root);
      const moved = remoteRecords.read(root, (files) => {
        const base = checked(recordsGit.readFullHead(files.root)).text;
        const target = join(records.statusDirectory('plan', status), basename(path));
        const paths = [path, target];
        const stale = () => refuseDelivery(path + ' changed before the build claimed it');
        // A crash can leave the exact claim on the remote and local HEAD at its parent.
        if (base !== selection.base) {
          const { runs } = checked(recordsGit.listCommitRuns(files.root, base));
          const move = checked(recordsGit.listCommitPaths(files.root, base));
          const expected = { runs: [run], parents: [selection.base], paths };
          if (canonicalJson({ runs, ...move }) !== canonicalJson(expected)) return stale();
          if (files.exists(path) || !files.exists(target)) return stale();
          const claimed = readAccepted(root, files, target);
          if (records.readRecordBody(claimed.text) !== records.readRecordBody(selection.text))
            return stale();
        } else if (files.readText(path) !== selection.text) return stale();
        const upstream = recordsGit.containsCommit(root, base, '@{upstream}');
        if ('failure' in upstream)
          return refuseDelivery(`${root} has no upstream to push to: ${upstream.failure}`);
        if (!upstream.holds)
          return refuseDelivery('the records upstream diverged from the selected revision');
        const { worktrees } = checked(recordsGit.listWorktrees(root));
        if (!worktrees.some((tree) => tree.path === root && tree.branch === repository.branch))
          return refuseDelivery('the records default branch must be checked out to claim');
        let commit = base;
        if (base === selection.base) {
          const change = recordsCatalog.changeStatus(files, request);
          const message = `Move ${change.path} to ${status}`;
          commit = checked(recordsGit.commitPaths(files.root, paths, message, { run })).commit;
        }
        const changed = checked(recordsGit.listChangedFiles(root)).files;
        if (local.describe(target) !== 'absent' || paths.some((p) => changed.includes(p)))
          return refuseDelivery('local changes prevent fast-forwarding the claim for ' + path);
        if (checked(recordsGit.readFullHead(root)).text !== selection.base)
          return refuseDelivery('the local records branch moved before the claim');
        if (base !== selection.base) return { path: target, commit: base };
        const push = { ...repository, base, commit };
        const pushed = checked(recordsGit.pushCommit(files.root, push));
        if ('moved' in pushed) return refuseDelivery('the records revision moved during the claim');
        return { path: target, commit };
      });
      checked(recordsGit.fastForward(root, repository.branch, moved.commit));
      return moved.path;
    },
    async publishSavedReport(path, digest, env, journal) {
      const { root, files } = recordsOf(env);
      const args = [root, path, digest, env, journal] as const;
      const published = await reports.resumePublication(...args, (report, evidence) =>
        complete(path, report, env, journal, evidence),
      );
      if (published !== undefined || checkouts.recordPlaceOf(path)?.status !== '030-in-progress')
        return published;
      const matches = (remote: checkouts.PuniCheckoutFiles) =>
        remote.exists(path) && remote.readText(path) === files.readText(path);
      if (!remoteRecords.read(root, matches))
        return refuseDelivery(path + ' has no matching published claim');
      return undefined;
    },
    async leaves(plan, digest, journal, env, rounds) {
      const root = env.workspace.root;
      const directory = resolve(root, journal);
      const branch = await git.baseBranch(root);
      const key = digest.slice(0, 12);
      const execution = leafExecution(env.run?.runId);
      const leafJournal = createLeafJournal(git, join(directory, 'leaves.json'), execution);
      const authority = plans.mergeAuthorityOf(plan);
      if ('problem' in authority) return refuseDelivery(authority.problem);
      const receipts = records.handoffJournal(git, directory, digest);
      const builds = needs.leafBuilds({
        execution,
        bindWorktree: leafJournal.bindWorktree,
        root,
        remote: 'origin',
        branch,
        runId: `build-${key}`,
        key,
        mayMerge: authority.mayMerge,
        ...(plan.schema === 'puni.plan/9' && {
          acceptedSource: {
            ...acceptedSourceOf(needs.recordsGit, plan.deliveryTarget),
            ...receipts,
          },
        }),
        openPullRequest: (at, head, title) =>
          git.openPullRequest(at, { base: branch, head, title }),
        pullRequestEnd: (...args) => git.pullRequestEnd(...args),
        verifiedPullRequestMerge: (at, proof) => git.verifiedPullRequestMerge(at, proof),
        pullRequestChecks: (...args) => git.pullRequestChecks(...args),
        mergePullRequest: (at, head, commit) => git.mergePullRequest(at, head, commit),
        agent: async (leaf, attempt, workspace, earlier) => {
          await execution.dispatch();
          const round = await rounds.perform({
            task: 'leaf',
            key: `${leaf.number}#${String(attempt)}`,
            instructions:
              'Do this leaf of the plan in the directory given: change only the paths it touches, write its tests and documentation, and commit. Do not push. Name what you add so that each use reads clearly: a verb for what changes something, the value it returns for what does not, an assertion for a boolean, and a named option rather than a bare true or false. Where earlier says why the attempt before this one failed, do not fail that way again. Reply with each decision you made that the plan did not, saying whether it goes against the design.',
            input: {
              leaf,
              attempt,
              directory: workspace.directory,
              goal: plan.plan.goal,
              ...(earlier === undefined ? {} : { earlier }),
            },
            replySchema: buildLeafReplySchema,
            workspace,
          });
          execution.signal?.throwIfAborted();
          return 'failure' in round ? round : round.reply;
        },
        gateCommand: gateCommand('affected'),
      });
      const scoreLeaf: plans.PuniLeafChecks['score'] = async (leaf, candidate, review) => {
        const round = await rounds.perform({
          task: 'score-leaf',
          key: `${leaf.number}@${candidate.commit}${review === 'fresh' ? '/fresh' : ''}`,
          hint: hintOf('score'),
          instructions:
            'Read the change from base to commit against the leaf: its tests, documentation and what it traces. Reply with the chance that it does what was asked, as a percentage from 0 to 100, and why.',
          input: { leaf, base: candidate.base, commit: candidate.commit },
          replySchema: buildLeafScoreReplySchema,
        });
        if ('failure' in round)
          throw new PuniBuildStepFailed({
            details: { reason: `the leaf could not be scored: ${round.failure}` },
          });
        return round.reply;
      };
      const takenFile = join(directory, 'taken.json');
      return {
        work: {
          ...builds.work,
          handOut: (leaf) => {
            const path = join(directory, 'cited', `${leaf.number}.txt`);
            const cited = git.readText(path)?.trim();
            const pending = `do it, then write its result, ${leaf.result ?? ''}, in ${path}`;
            return Promise.resolve(cited === undefined || cited === '' ? { pending } : { cited });
          },
        },
        checks: { ...builds.checks, score: scoreLeaf },
        deliveries: builds.deliveries,
        checkedReceipt: (number) => receipts.checkedReceipt(number),
        journal: leafJournal,
        taken: takenLeavesAt(git, takenFile, execution),
      };
    },
    async review(plan, env, settings) {
      const template = plan.plan.finalReview;
      if (!template) return refuseDelivery('the plan names no template for its final review');
      const workspace = env.workspace.root;
      const revision = await git.fetchTip(workspace, await git.baseBranch(workspace));
      const { root, files } = recordsOf(env);
      const config = reviewDispatch(getConfig());
      const context =
        config instanceof type.errors ? undefined : config.configurable[dispatchContextKey];
      const profiles = context && {
        profile: context.choice.profile,
        prove: context.choice.byHint.prove ?? context.profiles.hints.prove,
      };
      const digest = 'acceptedDigest' in plan ? plan.acceptedDigest : plans.buildDigest(plan);
      const inputs = [digest, settings ?? null, profiles ?? null, template, revision];
      const identity = sha256(canonicalJson(inputs));
      const request = settings && {
        identity,
        profiles,
        instruction: `Review what the build of ${plan.plan.record.title} delivered. Build request ${identity}.`,
        maxRuns: settings.strictnessSettings.finalReview.maxDiscoveryRounds,
      };
      const sources = { template, files, root, remoteRecords, recordsCatalog };
      const review = plans.judgeProvingFinalReview(plan, revision, sources, request);
      if (plan.schema !== 'puni.plan/9' || !('record' in review) || review.problem) return review;
      const text =
        remoteRecords.read(root, (remote) =>
          recordsCatalog.locate(remote, review.record) ? remote.readText(review.record) : undefined,
        ) ?? files.readText(review.record);
      return { ...review, findings: records.reviewFollowUp(records.readFiledReview(text)) };
    },
    async gate(env) {
      const root = env.workspace.root;
      const revision = await git.fetchTip(root, await git.baseBranch(root));
      const run = await git.runAt(root, revision, gateCommand());
      return run.passed ? { revision } : { failure: run.output };
    },
    complete,
  };
}
