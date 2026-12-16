import { type PuniOrFailure, scrubbedFields } from '@puni-monorepo/shared-failures';
import { join, resolve } from 'node:path';
import {
  type PuniCheckoutFiles,
  type PuniCheckoutFilesResource,
  recordPlaceOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  finalReviewRun,
  judgeProvingFinalReview,
  type PuniLeafChecks,
  type PuniLeafDeliveries,
  type PuniLeafWorkers,
} from '@puni-monorepo/shared-plan';
import {
  authorOf,
  finalReviewKind,
  readFiledReview,
  PuniReviewRecordInvalid,
  judgePlanForm2,
  type PuniPlanForm2,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { isProfileHint } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import type { PuniBuildHost, PuniBuildPlanRecord } from './build';
import { buildLeafReplySchema, buildLeafScoreReplySchema } from './build-replies';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { readJson } from './build-files';
import { PuniPlanUnbuildable, PuniBuildStepFailed } from './failures';
import {
  buildRecordDataOf,
  buildReportPublication,
  type PuniBuildRecordsGit,
} from './build-report-publication';
import { createLeafJournal } from './leaf-journal';

/** Completion uses the records remote as evidence even when a local publish attempt failed. */
export interface PuniBuildHostRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly recordsGit: PuniBuildRecordsGit;
  readonly remoteRecords: PuniRemoteRecords;
  readonly judgeBuildable: (
    document: Extract<PuniPlanForm2, { plan: unknown }>,
  ) => readonly string[];
  readonly git: {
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
    pullRequestEnd(
      directory: string,
      head: string,
    ): Promise<{ readonly merged: string } | { readonly closed: string } | undefined>;
    pullRequestChecks(
      directory: string,
      head: string,
      commit: string,
    ): Promise<PuniOrFailure<{ readonly passed: true }> | undefined>;
    mergePullRequest(
      directory: string,
      head: string,
      commit: string,
    ): Promise<{ readonly merged: string } | { readonly refused: string }>;
    readText(path: string): string | undefined;
    writeText(path: string, text: string): void;
  };
  readonly leafBuilds: (options: PuniLeafBuildOptions) => {
    readonly work: Pick<PuniLeafWorkers, 'perform'>;
    readonly checks: Omit<PuniLeafChecks, 'score'>;
    readonly deliveries: PuniLeafDeliveries;
  };
}

const hintOf = (name: string) => (isProfileHint(name) ? name : undefined);

const takenLeaves = type({
  '[string]': {
    number: 'string',
    'commits?': 'string[]',
    'cited?': 'string',
    tests: 'string[]',
    docs: 'string[]',
    scores: 'number[]',
    docsNone: 'string[]',
    points: 'string[]',
  },
});

const claimFile = type({ digest: 'string' });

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
  const readFile = <Schema extends type.Any>(
    path: string,
    schema: Schema,
    fallback: Schema['infer'],
  ): Schema['infer'] => readJson(git.readText(path), path, schema, fallback);
  const recordsOf = (env: PuniServiceCallEnv) => {
    const found = checkoutRegistry.locate(env.workspace.root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    const state = checkoutRegistry.resolve(found, 'system-state');
    return {
      root: records.root,
      files: checkoutFiles.open(records.root, records.type),
      state: state.root,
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
      const read: PuniBuildPlanRecord = {
        path: file.path,
        status,
        document,
        unbuildable: needs.judgeBuildable(document),
      };
      return Promise.resolve(read);
    },
    claim(digest, journal, env) {
      const path = join(journalOf(env, journal), 'claim.json');
      const held = readFile(path, claimFile.or('undefined'), undefined)?.digest;
      if (held !== undefined && held !== digest) {
        return Promise.resolve(`the journal ${journal} holds the build of another plan, ${held}`);
      }
      git.writeText(path, JSON.stringify(scrubbedFields({ digest })));
      return Promise.resolve(undefined);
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
      const builds = needs.leafBuilds({
        root,
        remote: 'origin',
        branch,
        runId: `build-${key}`,
        key,
        mayMerge: plan.plan.mayMerge,
        openPullRequest: (at, head, title) =>
          git.openPullRequest(at, { base: branch, head, title }),
        pullRequestEnd: (at, head) => git.pullRequestEnd(at, head),
        pullRequestChecks: (at, head, commit) => git.pullRequestChecks(at, head, commit),
        mergePullRequest: (at, head, commit) => git.mergePullRequest(at, head, commit),
        agent: async (leaf, attempt, workspace, earlier) => {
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
          return 'failure' in round ? round : round.reply;
        },
        gateCommand: gateCommand(`origin/${branch}`),
      });
      const scored = async (
        leaf: { readonly number: string },
        candidate: { readonly base: string; readonly commit: string },
        review: 'first' | 'fresh',
      ) => {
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
      const leavesFile = join(directory, 'leaves.json');
      const takenFile = join(directory, 'taken.json');
      return {
        work: {
          perform: (leaf, attempt, earlier) => builds.work.perform(leaf, attempt, earlier),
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
          runTest: (candidate, name, side) => builds.checks.runTest(candidate, name, side),
          gate: (candidate) => builds.checks.gate(candidate),
          score: scored,
        },
        deliveries: builds.deliveries,
        journal: createLeafJournal(git, leavesFile),
        taken: {
          read: () =>
            Promise.resolve(new Map(Object.entries(readFile(takenFile, takenLeaves, {})))),
          write: (leaf) => {
            const all = readFile(takenFile, takenLeaves, {});
            git.writeText(
              takenFile,
              JSON.stringify(scrubbedFields({ ...all, [leaf.number]: leaf })),
            );
            return Promise.resolve();
          },
        },
      };
    },
    async review(plan, env) {
      const template = plan.plan.finalReview;
      if (template === undefined)
        throw new PuniPlanUnbuildable({
          details: { reason: 'the plan names no template for its final review' },
        });
      const revision = await git.fetchTip(
        env.workspace.root,
        await git.baseBranch(env.workspace.root),
      );
      const { root, files } = recordsOf(env);
      const reviews = (checkout: PuniCheckoutFiles) => {
        // A review record that does not read is the records.review rule's finding, not this one.
        return (
          recordsCatalog
            .list(checkout)
            .filter(({ kind }) => kind === finalReviewKind)
            .flatMap(({ path }) => {
              try {
                return [{ path, read: readFiledReview(checkout.readText(path)) }];
              } catch (cause) {
                if (cause instanceof PuniReviewRecordInvalid) return [];
                throw cause;
              }
            })
            .filter(
              ({ read }) =>
                read.commit === revision &&
                read.review.template?.id === template.id &&
                read.review.template.version === template.version,
            )
            // Filing order: a rerun filed the same day takes a suffixed name, which may sort before the first.
            .sort(
              (a, b) =>
                (a.read.createdAt ?? '').localeCompare(b.read.createdAt ?? '') ||
                a.path.localeCompare(b.path),
            )
        );
      };
      const freshest = (filed: ReturnType<typeof reviews>) =>
        filed.findLast(({ read }) => read.review.bugProofs !== undefined) ?? filed.at(-1);
      const last =
        needs.remoteRecords.read(root, (remote) => freshest(reviews(remote))) ??
        freshest(reviews(files));
      if (last === undefined) {
        const by = `${template.id}@${template.version}`;
        return {
          revision,
          missing: `no final review of ${revision} by ${by} is filed. ${finalReviewRun(plan, template, revision)}`,
        };
      }
      return {
        revision,
        record: last.path,
        problem: judgeProvingFinalReview(plan, revision, last.read),
      };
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
