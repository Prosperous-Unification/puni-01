import { scrubbedFields } from '@puni-monorepo/shared-failures';
import { planningModule, buildStrictnessSchema } from '@puni-monorepo/shared-planning';
import { getConfig } from '@langchain/langgraph';
import { dispatchContextKey } from './plan-run';
import { DiBag } from 'di-bag';
import { join, resolve } from 'node:path';
import {
  type PuniRepositoryPairsRequirements,
  type PuniCheckoutFilesResource,
  recordPlaceOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  buildDigest,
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
import { buildOverrides, type PuniBuildHost, type PuniBuildPlanRecord } from './build';
import { buildLeafReplySchema, buildLeafScoreReplySchema } from './build-replies';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { findVisits } from './point-tasks';
import { readJson } from './build-files';
import { PuniPlanUnbuildable, PuniBuildStepFailed } from './failures';
import {
  buildRecordDataOf,
  buildReportPublication,
  type PuniBuildRecordsGit,
} from './build-report-publication';
import { createLeafJournal, leafExecution, takenLeavesAt } from './leaf-journal';

/**
 * Leaf builds bind worktrees to journaled attempts. Recovery passes their recorded PR identity to Git
 * even when the host resolves a new default branch. A fresh journal reads its build preset from
 * the records commit at claim time. Completion checks publication on the records remote.
 */
export interface PuniBuildHostRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordsGit: PuniBuildRecordsGit & PuniRepositoryPairsRequirements['git'];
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
      pullRequest: { readonly base: string; readonly head: string; readonly title: string },
    ): Promise<string>;
    readText(path: string): string | undefined;
    writeText(path: string, text: string): void;
  };
  readonly leafBuilds: (
    options: PuniLeafBuildOptions &
      Pick<ReturnType<typeof createLeafJournal>, 'execution' | 'bindWorktree'>,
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
const claimFile = type({
  digest: 'string',
  'settings?': {
    source: 'string',
    commit: 'string | null',
    digest: 'string',
    overrides: { '[string]': 'unknown' },
    defaults: buildStrictnessSchema,
    strictnessSettings: buildStrictnessSchema,
    provenance: {
      '[string]':
        "'default' | 'preset' | 'override' | 'compatibility' | 'owner policy' | 'risk floor'",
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

/** The completed plan and its assessment must be present together on the records default branch. */
export function createBuildHost(needs: PuniBuildHostRequirements): PuniBuildHost {
  const { checkoutRegistry, checkoutFiles, recordsCatalog, git } = needs;
  const { publishedReport, publishSavedReport, reviewIsPublished, forwardRecords } =
    buildReportPublication(needs);
  const recordsOf = (env: PuniServiceCallEnv) => {
    const found = checkoutRegistry.locate(env.workspace.root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    return {
      root: records.root,
      files: checkoutFiles.open(records.root, records.type),
      rules: found.registry.rulesVersion,
    };
  };
  const journalOf = (env: PuniServiceCallEnv, journal: string) =>
    resolve(env.workspace.root, journal);

  return {
    readPlan(path, env) {
      const { files } = recordsOf(env);
      const file = recordsCatalog.locate(files, path);
      if (file?.kind !== 'plan')
        throw new PuniPlanUnbuildable({ details: { reason: `${path} is no plan record` } });
      const status = recordPlaceOf(file.path)?.status;
      if (status === undefined)
        throw new PuniPlanUnbuildable({ details: { reason: `${file.path} has no status` } });
      const judged = judgePlanForm2(buildRecordDataOf(files, file.path, 'plan'));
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
      return Promise.resolve<PuniBuildPlanRecord>({
        path: file.path,
        status,
        document,
        unbuildable: needs.judgeBuildable(document),
      });
    },
    async claim(digest, journal, env, inputs) {
      const path = join(journalOf(env, journal), 'claim.json');
      const held = readJson(git.readText(path), path, claimFile.or('undefined'), undefined);
      if (held !== undefined && held.digest !== digest)
        return `the journal ${journal} holds the build of another plan, ${held.digest}`;
      if (held !== undefined) return held.settings;
      if (inputs === undefined) {
        git.writeText(path, JSON.stringify(scrubbedFields({ digest })));
        return undefined;
      }
      const { root } = recordsOf(env);
      const head = needs.recordsGit.readFullHead(root);
      if ('failure' in head) throw new PuniPlanUnbuildable({ details: { reason: head.failure } });
      const container = DiBag.createBuilder()
        .withInstalledModules([planningModule])
        .withServices({ git: () => needs.recordsGit })
        .buildContainer();
      try {
        const level = buildStrictnessSchema.get('strictness').or('undefined')(inputs['strictness']);
        if (level instanceof type.errors)
          throw new PuniPlanUnbuildable({ details: { reason: 'strictness ' + level.summary } });
        const settings = container.resolve('planningSettings').resolveBuild({
          root,
          commit: head.text,
          settings: inputs['settings-preset'],
          set: buildOverrides(inputs),
          strictness: level,
        });
        if (settings.strictnessSettings.finalReview.maxDiscoveryRounds > findVisits)
          throw new PuniPlanUnbuildable({
            details: { reason: `finalReview.maxDiscoveryRounds exceeds ${String(findVisits)}` },
          });
        git.writeText(path, JSON.stringify(scrubbedFields({ digest, settings })));
        return settings;
      } finally {
        await container.close();
      }
    },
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
      const directory = journalOf(env, journal);
      const root = env.workspace.root;
      const branch = await git.baseBranch(root);
      const key = digest.slice(0, 12);
      const execution = leafExecution(env.run?.runId);
      const leafJournal = createLeafJournal(git, join(directory, 'leaves.json'), execution);
      const builds = needs.leafBuilds({
        execution,
        bindWorktree: (number, attempt, worktree) =>
          leafJournal.bindWorktree(number, attempt, worktree),
        root,
        remote: 'origin',
        branch,
        runId: `build-${key}`,
        key,
        mayMerge:
          plan.schema === 'puni.plan/8' ? plan.mergeDecision?.by === 'puni' : plan.plan.mayMerge,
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
          plan.schema === 'puni.plan/8' ? plan.acceptedDigest : buildDigest(plan),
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
