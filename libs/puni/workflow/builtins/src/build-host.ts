import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { join, resolve } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  recordPlaceOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  judgeFinalReview,
  type PuniLeafChecks,
  type PuniLeafDeliveries,
  type PuniLeafWorkers,
} from '@puni-monorepo/shared-plan';
import {
  authorOf,
  isBuildReport,
  readFiledReview,
  PuniReviewRecordInvalid,
  judgePlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniPlanForm2,
  type PuniRecordsCatalog,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { isProfileHint } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import type { PuniBuildHost, PuniBuildPlanRecord } from './build';
import { buildLeafReplySchema, buildLeafScoreReplySchema } from './build-replies';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { PuniPlanUnbuildable, PuniBuildStepFailed } from './failures';

export interface PuniBuildHostRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly judgeBuildable: (
    document: Extract<PuniPlanForm2, { plan: unknown }>,
  ) => readonly string[];
  readonly git: {
    baseBranch(root: string): Promise<string>;
    fetchTip(root: string, branch: string): Promise<string>;
    commit(root: string, paths: readonly string[], message: string): Promise<void>;
    push(root: string): Promise<void>;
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

const leafEntries = type({
  '[string]': type({ state: "'started'", failures: 'number' })
    .or({ state: "'failed'", failures: 'number', reason: 'string', 'stops?': 'string[]' })
    .or({ state: "'done' | 'pending'", failures: 'number', delivery: 'string' }),
});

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

/** `fallback` when the file is absent; throws naming the file when it does not meet `schema`. */
function readJson<Schema extends type.Any>(
  text: string | undefined,
  path: string,
  schema: Schema,
  fallback: Schema['infer'],
): Schema['infer'] {
  if (text === undefined) return fallback;
  const read: unknown = schema(JSON.parse(text));
  if (read instanceof type.errors)
    throw new PuniPlanUnbuildable({
      details: { reason: `${path} is not what a build keeps: ${read.summary}` },
    });
  return read;
}

const affectedGate = (base: string) => [
  'sh',
  '-c',
  `bun install --frozen-lockfile >/dev/null && if grep -q '"gate:affected"' package.json; then NX_BASE=${base} bun run gate:affected; else bun run gate; fi`,
];

/** Each records move and filing is a commit of its own, pushed at once; a failed push stops the run. */
export function createBuildHost(needs: PuniBuildHostRequirements): PuniBuildHost {
  const { checkoutRegistry, checkoutFiles, recordsCatalog, git } = needs;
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
  const dataOf = (env: PuniServiceCallEnv, path: string, kind: 'plan' | 'assessment'): unknown => {
    const body = readRecordBody(recordsOf(env).files.readText(path));
    const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
    return held?.kind === 'document' ? held.document : undefined;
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
      const judged = judgePlanForm2(dataOf(env, file.path, 'plan'));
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
      git.writeText(path, JSON.stringify({ digest }));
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
    findReport(digest, env) {
      const { files } = recordsOf(env);
      const found = recordsCatalog
        .list(files)
        .filter(({ kind }) => kind === 'assessment')
        .find(({ path }) => {
          const held = dataOf(env, path, 'assessment');
          return isBuildReport(held) && held.plan.digest === digest;
        });
      return Promise.resolve(found?.path);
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
        pullRequestChecks: (at, head) => git.pullRequestChecks(at, head),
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
        testCommand: (file, title, report) => [
          'bun',
          'test',
          `./${file}`,
          ...(title === undefined ? [] : ['-t', title]),
          '--reporter=junit',
          `--reporter-outfile=${report}`,
        ],
        gateCommand: affectedGate(`origin/${branch}`),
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
        journal: {
          read: () =>
            Promise.resolve(new Map(Object.entries(readFile(leavesFile, leafEntries, {})))),
          write: (number, entry) => {
            const all = readFile(leavesFile, leafEntries, {});
            git.writeText(leavesFile, JSON.stringify({ ...all, [number]: entry }));
            return Promise.resolve();
          },
        },
        taken: {
          read: () =>
            Promise.resolve(new Map(Object.entries(readFile(takenFile, takenLeaves, {})))),
          write: (leaf) => {
            const all = readFile(takenFile, takenLeaves, {});
            git.writeText(takenFile, JSON.stringify({ ...all, [leaf.number]: leaf }));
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
      const by = `${template.id}@${template.version}`;
      const { title } = plan.plan.record;
      const { files } = recordsOf(env);
      // A review record that does not read is the records.review rule's finding, not this one.
      const filed = recordsCatalog
        .list(files)
        .filter(({ kind }) => kind === 'assessment-review')
        .flatMap(({ path }) => {
          try {
            return [{ path, read: readFiledReview(files.readText(path)) }];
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
        .sort((a, b) => a.path.localeCompare(b.path));
      const last = filed.at(-1);
      if (last === undefined) {
        return {
          revision,
          missing: [
            `no final review of ${revision} by ${by} is filed. In a checkout at ${revision}, run`,
            `puni workflow run review --state STATE --input template=${by} --input subject=${revision}`,
            `--input instruction="Review what the build of ${title} delivered."`,
            '--input journal=JOURNAL',
            `--input title="Final review of ${title}" --input topics=build,review`,
            `--input summary="The final review of the build of ${title}."`,
            'until it is done, then next',
          ].join(' '),
        };
      }
      return {
        revision,
        record: last.path,
        problem: judgeFinalReview(plan, revision, last.read),
      };
    },
    async gate(env) {
      const root = env.workspace.root;
      const revision = await git.fetchTip(root, await git.baseBranch(root));
      const command = ['sh', '-c', 'bun install --frozen-lockfile >/dev/null && bun run gate'];
      const run = await git.runAt(root, revision, command);
      return run.passed ? { revision } : { failure: run.output };
    },
    async complete(path, report, env) {
      const { root, files, rules } = recordsOf(env);
      const title = `Build of ${recordPlaceOf(path)?.name.split('/').at(-1)?.replace(/\.md$/u, '') ?? path}`;
      const record = recordsCatalog.file(files, {
        kind: 'assessment',
        title,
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
        [record, moved.from, moved.path, report.review.record],
        `File ${record}, and complete ${moved.path}`,
      );
      await git.push(root);
      return record;
    },
  };
}
