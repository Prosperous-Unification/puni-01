import { getConfig } from '@langchain/langgraph';
import { dispatchContextKey } from './plan-run';
import { join, resolve } from 'node:path';
import {
  type PuniRepositoryPairsRequirements,
  type PuniCheckoutFilesResource,
  isRecord,
  recordPlaceOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  buildDigest,
  mergeAuthorityOf,
  judgeForm2Acceptance,
  judgeProvingFinalReview,
  type PuniLeafChecks,
  type PuniLeafDeliveries,
  type PuniLeafWorkers,
} from '@puni-monorepo/shared-plan';
import {
  authorOf,
  judgePlanForm2,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { canonicalJson, sha256, isProfileHint } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import type { PuniBuildHost, PuniBuildPlanRecord } from './build';
import { buildLeafReplySchema, buildLeafScoreReplySchema } from './build-replies';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { createJournalClaim } from './build-files';
import { PuniPlanUnbuildable, PuniBuildStepFailed } from './failures';
import * as publication from './build-report-publication';
import { createLeafJournal, leafEntriesAt, leafExecution, takenLeavesAt } from './leaf-journal';

/**
 * Leaf builds bind worktrees to journaled attempts. Recovery passes their recorded PR identity to Git
 * even when the host resolves a new default branch. A fresh journal reads its build preset from
 * the records commit at claim time. First acquisition and same-owner replay share a journal lock.
 * Version 9 passes the accepted endpoint through to the delivery worktree.
 * Only an explicit transfer can admit a different store after terminal and receipt verification. Completion checks publication on the records remote.
 */
export interface PuniBuildHostRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordsGit: publication.PuniBuildRecordsGit & PuniRepositoryPairsRequirements['git'];
  readonly remoteRecords: PuniRemoteRecords;
  readonly judgeBuildable: (document: PuniBuildPlanRecord['document']) => readonly string[];
  readonly git: Pick<
    PuniLeafBuildOptions,
    'pullRequestEnd' | 'verifiedPullRequestMerge' | 'pullRequestChecks' | 'mergePullRequest'
  > & {
    /** Reads the commit that added the completed plan, even after later edits or commits. */
    readRecordAddition<T>(
      root: string,
      path: string,
      read: (checkout: string, commit: string) => T,
    ): Promise<T | undefined>;
    push(root: string): Promise<void>;
    baseBranch(root: string): Promise<string>;
    fetchTip(root: string, branch: string): Promise<string>;
    commit(root: string, paths: readonly string[], message: string): Promise<void>;
    runAt(
      root: string,
      revision: string,
      command: readonly string[],
    ): Promise<{ readonly passed: boolean; readonly output: string }>;
    openPullRequest(
      directory: string,
      pullRequest: Readonly<{ base: string; head: string; title: string }>,
    ): Promise<string>;
    readText(path: string): string | undefined;
    writeText(path: string, text: string): void;
  };
  readonly leafBuilds: (
    options: PuniLeafBuildOptions &
      Pick<ReturnType<typeof createLeafJournal>, 'execution' | 'bindWorktree'> & {
        readonly acceptedSource?: ReturnType<typeof acceptedSourceOf>;
      },
  ) => {
    readonly work: Pick<PuniLeafWorkers, 'perform' | 'release'>;
    readonly checks: Omit<PuniLeafChecks, 'score'>;
    readonly deliveries: PuniLeafDeliveries;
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

export function gateCommand(base?: string): string[] {
  return [
    'bun',
    '-e',
    `const base: string | undefined = ${base === undefined ? 'undefined' : JSON.stringify(base)};
const install = Bun.spawnSync(['bun', 'install', '--frozen-lockfile'], { stdout: 'ignore', stderr: 'inherit' });
if (install.exitCode !== 0) {
  process.exitCode = install.exitCode ?? 1;
} else {
  const affected = base !== undefined && typeof (await Bun.file('package.json').json()).scripts?.['gate:affected'] === 'string';
  const run = Bun.spawnSync(['bun', 'run', affected ? 'gate:affected' : 'gate'], {
    stdout: 'inherit', stderr: 'inherit',
    env: affected ? { ...Bun.env, NX_BASE: base } : Bun.env,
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
  git: Pick<PuniRepositoryPairsRequirements['git'], 'readRemoteDestinations'>,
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
        !isRecord(pr) ||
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
 * the completed plan and its assessment together on the records default branch. */
export function createBuildHost(needs: PuniBuildHostRequirements): PuniBuildHost {
  const { checkoutRegistry, checkoutFiles, recordsCatalog, git } = needs;
  const { publishedReport, publishSavedReport, reviewIsPublished, forwardRecords } =
    publication.buildReportPublication(needs);
  const recordsOf = (env: PuniServiceCallEnv) => {
    const found = checkoutRegistry.locate(env.workspace.root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    return {
      root: records.root,
      files: checkoutFiles.open(records.root, records.type),
      rules: found.registry.rulesVersion,
    };
  };

  return {
    readPlan(path, env) {
      const { root, files } = recordsOf(env);
      const file = recordsCatalog.locate(files, path);
      if (file?.kind !== 'plan')
        throw new PuniPlanUnbuildable({ details: { reason: `${path} is no plan record` } });
      const status = recordPlaceOf(file.path)?.status;
      if (status === undefined)
        throw new PuniPlanUnbuildable({ details: { reason: `${file.path} has no status` } });
      const judged = judgePlanForm2(publication.buildRecordDataOf(files, file.path, 'plan'));
      if ('problem' in judged)
        throw new PuniPlanUnbuildable({
          details: { reason: `${file.path} holds no plan of form 2: ${judged.problem}` },
        });
      const { document } = judged;
      if (document.plan === undefined || document.outcome !== 'accepted') {
        throw new PuniPlanUnbuildable({
          details: { reason: `${file.path} holds no accepted plan` },
        });
      }
      if (document.schema === 'puni.plan/9') {
        const problem = judgeForm2Acceptance(document, (commit, path) => {
          const read = needs.recordsGit.readCommittedText(root, commit, path);
          return 'text' in read ? read.text : undefined;
        });
        if (problem !== undefined) return refuseDelivery(problem);
      }
      return Promise.resolve<PuniBuildPlanRecord>({
        path: file.path,
        status,
        document,
        unbuildable: needs.judgeBuildable(document),
      });
    },
    claim: createJournalClaim({
      git,
      recordsGit: needs.recordsGit,
      recordsRoot: (env) => recordsOf(env).root,
      readLeaves: (path) => leafEntriesAt(git, path),
    }),
    async moveTo(path, status, env) {
      const { root, files } = recordsOf(env);
      const moved = recordsCatalog.changeStatus(files, {
        record: path,
        status,
        author: authorOf(env),
      });
      await git.commit(root, [moved.from, moved.path], `Move ${moved.path} to ${status}`);
      await git.push(root);
      return moved.path;
    },
    async publishSavedReport(path, digest, env) {
      const { root } = recordsOf(env);
      const published = publishedReport(root, path, digest);
      if (published !== undefined) return published.path;
      return recordPlaceOf(path)?.status === '040-completed'
        ? publishSavedReport(root, path, digest)
        : undefined;
    },
    async leaves(plan, digest, journal, env, rounds) {
      const root = env.workspace.root;
      const directory = resolve(root, journal);
      const branch = await git.baseBranch(root);
      const key = digest.slice(0, 12);
      const execution = leafExecution(env.run?.runId);
      const leafJournal = createLeafJournal(git, join(directory, 'leaves.json'), execution);
      const authority = mergeAuthorityOf(plan);
      if ('problem' in authority) return refuseDelivery(authority.problem);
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
          acceptedSource: acceptedSourceOf(needs.recordsGit, plan.deliveryTarget),
        }),
        openPullRequest: (at, head, title) =>
          git.openPullRequest(at, { base: branch, head, title }),
        pullRequestEnd: (at, head) => git.pullRequestEnd(at, head),
        verifiedPullRequestMerge: (at, proof) => git.verifiedPullRequestMerge(at, proof),
        pullRequestChecks: (at, head, commit) => git.pullRequestChecks(at, head, commit),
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
        gateCommand: gateCommand(`origin/${branch}`),
      });
      const scoreLeaf: PuniLeafChecks['score'] = async (leaf, candidate, review) => {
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
            return Promise.resolve(
              cited === undefined || cited === ''
                ? { pending: `do it, then write its result, ${leaf.result ?? ''}, in ${path}` }
                : { cited },
            );
          },
        },
        checks: {
          ...builds.checks,
          score: scoreLeaf,
        },
        deliveries: builds.deliveries,
        journal: leafJournal,
        taken: takenLeavesAt(git, takenFile, execution),
      };
    },
    async review(plan, env, settings) {
      const template = plan.plan.finalReview;
      if (template === undefined)
        throw new PuniPlanUnbuildable({
          details: { reason: 'the plan names no template for its final review' },
        });
      const workspace = env.workspace.root;
      const revision = await git.fetchTip(workspace, await git.baseBranch(workspace));
      const { root, files } = recordsOf(env);
      const config = reviewDispatch(getConfig());
      const context =
        config instanceof type.errors ? undefined : config.configurable[dispatchContextKey];
      const profiles =
        context === undefined
          ? undefined
          : {
              profile: context.choice.profile,
              prove: context.choice.byHint.prove ?? context.profiles.hints.prove,
            };
      const identity = sha256(
        canonicalJson([
          'acceptedDigest' in plan ? plan.acceptedDigest : buildDigest(plan),
          settings ?? null,
          profiles ?? null,
          template,
          revision,
        ]),
      );
      const request = settings && {
        identity,
        profiles,
        instruction: `Review what the build of ${plan.plan.record.title} delivered. Build request ${identity}.`,
        maxRuns: settings.strictnessSettings.finalReview.maxDiscoveryRounds,
      };
      return judgeProvingFinalReview(
        plan,
        revision,
        { template, files, root, remoteRecords: needs.remoteRecords, recordsCatalog },
        request,
      );
    },
    async gate(env) {
      const root = env.workspace.root;
      const revision = await git.fetchTip(root, await git.baseBranch(root));
      const run = await git.runAt(root, revision, gateCommand());
      return run.passed ? { revision } : { failure: run.output };
    },
    async complete(path, report, env) {
      const { root, rules } = recordsOf(env);
      let { files } = recordsOf(env);
      const published = publishedReport(root, path, report.plan.digest);
      if (published !== undefined) return published.path;
      if (recordPlaceOf(path)?.status === '040-completed') {
        return publishSavedReport(root, path, report.plan.digest, report);
      }
      const reviewPublished = reviewIsPublished(root, report.review.record);
      if (reviewPublished) {
        const originalPlan = files.readText(path);
        forwardRecords(root, files.readHeadCommit());
        files = checkoutFiles.open(root, 'system-records');
        const reused = publishedReport(root, path, report.plan.digest);
        if (reused !== undefined) return reused.path;
        if (files.readText(path) !== originalPlan)
          throw new PuniBuildStepFailed({
            details: { reason: `the plan at ${path} changed while updating the records checkout` },
          });
      }
      const title = `Build of ${recordPlaceOf(path)?.name.split('/').at(-1)?.replace(/\.md$/u, '') ?? path}`;
      // A report whose name another record holds is named by its plan's digest, the same in every
      // attempt; a repeated completion found its own report by digest above, so it never gets here.
      const record = recordsCatalog.file(files, {
        kind: 'assessment',
        title,
        suffix: { digest: report.plan.digest },
        topics: 'build',
        summary: 'What the build of the plan delivered, and the evidence that it passed.',
        commit: report.gate.revision,
        rules,
        body: `# ${title}\n\nThe build of ${report.plan.path}.\n\n\`\`\`json puni-data\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`,
        author: authorOf(env),
      });
      const moved = recordsCatalog.changeStatus(files, {
        record: path,
        status: '040-completed',
        author: authorOf(env),
      });
      // The final review a review run filed is committed with the report that names it, if it is not yet.
      await git.commit(
        root,
        [record, moved.from, moved.path, ...(reviewPublished ? [] : [report.review.record])],
        `File ${record}, and complete ${moved.path}`,
      );
      return publishSavedReport(root, moved.path, report.plan.digest);
    },
  };
}
