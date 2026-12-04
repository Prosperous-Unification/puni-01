import { join, resolve } from 'node:path';
import {
  type CheckoutFilesResource,
  placeRecord,
  type RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { LeafChecks, LeafDeliveries, LeafWork, RunPoint } from '@puni-monorepo/shared-plan';
import {
  authorOf,
  buildReport,
  judgePlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PlanForm2,
  type RecordsCatalog,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { isProfileHint } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import type { BuildSdk, ReadPlan } from './build';

/**
 * What the git side of a build is made from, as the host's `createGitLeafBuilds` takes it, but its
 * sandboxes: with how to open a pull request and ask the forge whether one merged.
 */
export interface LeafBuildOptions {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  readonly runId: string;
  readonly key: string;
  readonly mayMerge: boolean;
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  readonly pullRequestEnd: (
    directory: string,
    branch: string,
  ) => Promise<{ readonly merged: string } | { readonly closed: string } | undefined>;
  readonly pullRequestChecks: (
    directory: string,
    branch: string,
  ) => Promise<{ readonly passed: true } | { readonly failed: string } | undefined>;
  readonly mergePullRequest: (
    directory: string,
    branch: string,
    head: string,
  ) => Promise<{ readonly merged: string } | { readonly refused: string }>;
  readonly agent: (
    leaf: { readonly number: string },
    attempt: number,
    workspace: {
      readonly directory: string;
      readonly environment: Readonly<Record<string, string>>;
    },
  ) => Promise<{ readonly points: readonly RunPoint[] } | { readonly failed: string }>;
  /** The command that runs a leaf's test, and writes its JUnit report to the path `report`. */
  readonly testCommand: (
    file: string,
    title: string | undefined,
    report: string,
  ) => readonly string[];
  readonly gateCommand: readonly string[];
}

/**
 * What the build host needs: the records services, and the host's git (which pushes each records
 * commit alone and runs the whole gate guarded), files and leaf builds.
 */
export interface BuildHostRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly recordsCatalog: RecordsCatalog;
  readonly reviewTemplates: {
    load(root: string, id: string, version?: string): { readonly criteria: readonly unknown[] };
  };
  /** Why a build cannot start a plan, as the plan checks say. */
  readonly judgeBuildable: (document: Extract<PlanForm2, { plan: unknown }>) => readonly string[];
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
    openPullRequest(directory: string, head: string, base: string, title: string): Promise<string>;
    pullRequestEnd(
      directory: string,
      head: string,
    ): Promise<{ readonly merged: string } | { readonly closed: string } | undefined>;
    pullRequestChecks(
      directory: string,
      head: string,
    ): Promise<{ readonly passed: true } | { readonly failed: string } | undefined>;
    mergePullRequest(
      directory: string,
      head: string,
      commit: string,
    ): Promise<{ readonly merged: string } | { readonly refused: string }>;
    readText(path: string): string | undefined;
    writeText(path: string, text: string): void;
  };
  readonly leafBuilds: (options: LeafBuildOptions) => {
    readonly work: Pick<LeafWork, 'perform'>;
    readonly checks: Omit<LeafChecks, 'score'>;
    readonly deliveries: LeafDeliveries;
  };
}

/** The reply of a leaf's agent: the decisions it made that the plan did not. */
const leafReply = type({
  points: type({
    question: 'string > 0',
    decision: 'string > 0',
    againstDesign: 'boolean',
    touches: 'string[]',
  }).array(),
});

/** The reply of the agent that scores a finished leaf. */
const scoreReply = type({ confidence: '0 <= number <= 1', reason: 'string > 0' });

/** The reply of the final review: what it found, whether each is required, and the commit it is seen at. */
const reviewReply = type({
  findings: type({ what: 'string > 0', required: 'boolean', 'seen?': 'string' }).array(),
});

/** The profile hint `name`, which every hint a task gives is. */
const hintOf = (name: string) => (isProfileHint(name) ? name : undefined);

/** What the journal keeps of each leaf, as `LeafEntry` says. */
const leafEntries = type({
  '[string]': type({ state: "'started'", failures: 'number' })
    .or({ state: "'failed'", failures: 'number', reason: 'string', 'stops?': 'string[]' })
    .or({ state: "'done' | 'pending'", failures: 'number', delivery: 'string' }),
});

/** What was taken of each leaf, as `TakenLeaf` says. */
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

/** Who claimed a journal: the digest of the plan its build builds. */
const claimFile = type({ digest: 'string' });

/**
 * The JSON file at `path` read by `schema`, or `fallback` when there is none.
 *
 * @throws Error naming the file when it does not meet `schema`.
 */
function readJson<Schema extends type.Any>(
  text: string | undefined,
  path: string,
  schema: Schema,
  fallback: Schema['infer'],
): Schema['infer'] {
  if (text === undefined) return fallback;
  const read: unknown = schema(JSON.parse(text));
  if (read instanceof type.errors)
    throw new Error(`${path} is not what a build keeps: ${read.summary}`);
  return read;
}

/** The gate of what a change affects when the repository has one, else the whole gate. */
const affectedGate = (base: string) => [
  'sh',
  '-c',
  `bun install --frozen-lockfile >/dev/null && if grep -q '"gate:affected"' package.json; then NX_BASE=${base} bun run gate:affected; else bun run gate; fi`,
];

/**
 * The host `build` runs on: plans and reports in the records repository of the call's workspace,
 * each move and filing in a commit of its own, pushed to the checkout's upstream, a failed push
 * stopping the run; leaves through git and the run's agent profiles; the
 * whole gate as `bun run gate` in a worktree of the remote's base branch.
 */
export function createBuildHost(needs: BuildHostRequirements): BuildSdk['build'] {
  const { checkoutRegistry, checkoutFiles, recordsCatalog, git } = needs;
  const readFile = <Schema extends type.Any>(
    path: string,
    schema: Schema,
    fallback: Schema['infer'],
  ): Schema['infer'] => readJson(git.readText(path), path, schema, fallback);
  const recordsOf = (env: Env) => {
    const found = checkoutRegistry.locate(env.workspace.root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    const state = checkoutRegistry.resolve(found, 'system-state');
    return {
      root: records.root,
      files: checkoutFiles.open(records.root, records.type),
      state: state.root,
      rules: found.registry.rules,
    };
  };
  const dataOf = (env: Env, path: string, kind: 'plan' | 'assessment'): unknown => {
    const body = readRecordBody(recordsOf(env).files.readText(path));
    const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
    return held?.kind === 'document' ? held.document : undefined;
  };
  const journalOf = (env: Env, journal: string) => resolve(env.workspace.root, journal);

  return {
    readPlan(path, env) {
      const { files } = recordsOf(env);
      const file = recordsCatalog.locate(files, path);
      if (file?.kind !== 'plan') throw new Error(`${path} is no plan record`);
      const status = placeRecord(file.path)?.status;
      if (status === undefined) throw new Error(`${file.path} has no status`);
      const judged = judgePlanForm2(dataOf(env, file.path, 'plan'));
      if ('problem' in judged)
        throw new Error(`${file.path} holds no plan of form 2: ${judged.problem}`);
      const { document } = judged;
      if (document.plan === undefined || document.outcome !== 'accepted') {
        throw new Error(`${file.path} holds no accepted plan`);
      }
      const read: ReadPlan = {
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
          const held = buildReport(dataOf(env, path, 'assessment'));
          return !(held instanceof type.errors) && held.plan.digest === digest;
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
        openPullRequest: (at, head, title) => git.openPullRequest(at, head, branch, title),
        pullRequestEnd: (at, head) => git.pullRequestEnd(at, head),
        pullRequestChecks: (at, head) => git.pullRequestChecks(at, head),
        mergePullRequest: (at, head, commit) => git.mergePullRequest(at, head, commit),
        agent: async (leaf, attempt, workspace) => {
          const round = await rounds.perform({
            task: 'leaf',
            key: `${leaf.number}#${String(attempt)}`,
            instructions:
              'Do this leaf of the plan in the directory given: change only the paths it touches, write its tests and documentation, and commit. Do not push. Reply with each decision you made that the plan did not, saying whether it goes against the design.',
            input: { leaf, attempt, directory: workspace.directory, goal: plan.plan.goal },
            replySchema: leafReply,
            workspace,
          });
          return 'failed' in round ? round : round.reply;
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
        fresh: boolean,
      ) => {
        const round = await rounds.perform({
          task: 'score-leaf',
          key: `${leaf.number}@${candidate.commit}${fresh ? '/fresh' : ''}`,
          hint: hintOf('score'),
          instructions:
            'Read the change from base to commit against the leaf: its tests, documentation and what it traces. Reply with the chance that it does what was asked, and why.',
          input: { leaf, base: candidate.base, commit: candidate.commit },
          replySchema: scoreReply,
        });
        if ('failed' in round) throw new Error(`the leaf could not be scored: ${round.failed}`);
        return round.reply;
      };
      const leavesFile = join(directory, 'leaves.json');
      const takenFile = join(directory, 'taken.json');
      return {
        work: {
          perform: (leaf, attempt) => builds.work.perform(leaf, attempt),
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
    async review(plan, env, rounds) {
      const template = plan.plan.finalReview;
      if (template === undefined)
        throw new Error('the plan names no template for its final review');
      const { root, files, state, rules } = recordsOf(env);
      const { criteria } = needs.reviewTemplates.load(state, template.id, template.version);
      const revision = await git.fetchTip(
        env.workspace.root,
        await git.baseBranch(env.workspace.root),
      );
      const round = await rounds.perform({
        task: 'final-review',
        key: revision,
        hint: hintOf('review'),
        instructions:
          'Review what the build delivered, at the revision given, against the criteria. Reply with each finding, whether the plan requires it, and the commit where it is seen, if it is.',
        input: { goal: plan.plan.goal, revision, template, criteria },
        replySchema: reviewReply,
      });
      if ('failed' in round) throw new Error(`the final review could not run: ${round.failed}`);
      const { findings } = round.reply;
      const title = `Final review of ${plan.plan.record.title}`;
      const lines = findings.map(
        ({ what, required, seen }) =>
          `- ${what} (${required ? 'required' : 'not required'}${seen === undefined ? '' : `, seen at ${seen}`})`,
      );
      const record = recordsCatalog.file(files, {
        kind: 'assessment',
        title,
        topics: 'build,review',
        summary: `The final review of the build, by ${template.id}@${template.version}.`,
        commit: revision,
        rules,
        body: `# ${title}\n\n${lines.join('\n') || 'Nothing found.'}\n`,
        author: authorOf(env),
      });
      await git.commit(root, [record], `File ${record}`);
      await git.push(root);
      return {
        record,
        required: findings
          .filter(({ required }) => required)
          .map(({ what, seen }) => ({ what, seen })),
      };
    },
    async gate(env) {
      const root = env.workspace.root;
      const revision = await git.fetchTip(root, await git.baseBranch(root));
      const command = ['sh', '-c', 'bun install --frozen-lockfile >/dev/null && bun run gate'];
      const run = await git.runAt(root, revision, command);
      return run.passed ? { revision } : { failed: run.output };
    },
    async complete(path, report, env) {
      const { root, files, rules } = recordsOf(env);
      const title = `Build of ${placeRecord(path)?.name.split('/').at(-1)?.replace(/\.md$/u, '') ?? path}`;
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
      await git.commit(
        root,
        [record, moved.from, moved.path],
        `File ${record}, and complete ${moved.path}`,
      );
      await git.push(root);
      return record;
    },
  };
}
