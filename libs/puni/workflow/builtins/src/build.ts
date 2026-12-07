import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  type PuniLeafBuildPorts,
  buildDigest,
  buildLeaves,
  claimOf,
  judgeBuildReport,
  type PuniTakenLeaf,
} from '@puni-monorepo/shared-plan';
import {
  type PuniBuildReport,
  leavesOf,
  type PuniPlanForm2,
  type PuniRecordStatus,
  runLinkOf,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type PuniGraphWorkflow,
  type PuniTaskRounds,
  puniChannels,
  roundsTask,
  runTask,
} from '@puni-monorepo/shared-workflow';
import { lastValueChannel } from './closing';

/** An accepted plan of form 2, which holds its work. */
type BuiltPlan = Extract<PuniPlanForm2, { plan: unknown }>;

/** A plan record as the build reads it: where it lies, its status, its data, and why a build cannot start it. */
export interface PuniBuildPlanRecord {
  readonly path: string;
  readonly status: PuniRecordStatus;
  readonly document: BuiltPlan;
  /** What a build needs that the plan lacks, as the plan checks say; none when it can be built. */
  readonly unbuildable: readonly string[];
}

/**
 * The final review of the base's revision, as the host finds it: the review record a `review`
 * run of its own filed, with why it does not pass, as `judgeFinalReview` says; or, when none is
 * filed, what to run.
 */
export type PuniFinalReview =
  | {
      readonly revision: string;
      readonly record: string;
      readonly problem?: string | undefined;
    }
  | { readonly revision: string; readonly missing: string };

/**
 * What `build` needs from its host. The app binds each part to the records repository, git and
 * the agents, as `createBuildHost` does; a test binds fakes. The leaves get the step's agent
 * rounds, so they run through the run's profiles.
 */
export interface PuniBuildSdk {
  readonly build: PuniBuildHost;
}

/** What `build` asks of its host: plans and their records, the leaves' ports, the review and the gate. */
export interface PuniBuildHost {
  /** The plan record at `path`, a path or a name in the records repository. */
  readPlan(path: string, env: PuniServiceCallEnv): Promise<PuniBuildPlanRecord>;
  /** Claims `digest` for the run whose leaf journal is `journal`; why not, when another holds it. */
  claim(digest: string, journal: string, env: PuniServiceCallEnv): Promise<string | undefined>;
  /** Gives the record at `path` the status `status` in a commit of its own, and answers where it lies now. */
  moveTo(path: string, status: PuniRecordStatus, env: PuniServiceCallEnv): Promise<string>;
  /** The build report filed for `digest`; none when there is none. */
  findReport(digest: string, env: PuniServiceCallEnv): Promise<string | undefined>;
  /** What the leaves of `plan` run through, keeping their journal in `journal`. */
  leaves(
    plan: BuiltPlan,
    digest: string,
    journal: string,
    env: PuniServiceCallEnv,
    rounds: PuniTaskRounds,
  ): Promise<PuniLeafBuildPorts>;
  /** The final review of `plan` of the base's revision, filed by a `review` run of its own. */
  review(plan: BuiltPlan, env: PuniServiceCallEnv): Promise<PuniFinalReview>;
  /** Runs the whole gate on the final revision of the base: its commit, or why it fails. */
  gate(env: PuniServiceCallEnv): Promise<PuniOrFailure<{ readonly revision: string }>>;
  /** Files `report` and moves the plan at `path` to `040-completed`, with the final review it names when that is not committed yet, in one commit; answers the report's path. */
  complete(path: string, report: PuniBuildReport, env: PuniServiceCallEnv): Promise<string>;
}

/** `build`'s state: puni's channels, the plan, what it took of each leaf, the final review, the gate's revision and the filed report. */
const BuildState = Annotation.Root({
  ...puniChannels,
  plan: lastValueChannel<{ readonly path: string; readonly digest: string }>(),
  taken: lastValueChannel<readonly PuniTakenLeaf[]>(),
  reviewed: lastValueChannel<{ readonly record: string; readonly revision: string }>(),
  revision: lastValueChannel<string>(),
  filed: lastValueChannel<string>(),
});
type Shape = typeof BuildState.State;
type Update = typeof BuildState.Update;

/** How many leaves run at once when the input `atOnce` gives no number. */
const defaultAtOnce = 4;

/** The input `atOnce` as a whole number from 1. */
function atOnceOf(inputs: Readonly<Record<string, string>>): number {
  const given = inputs['atOnce'] ?? String(defaultAtOnce);
  const atOnce = Number(given);
  if (!Number.isInteger(atOnce) || atOnce < 1) {
    throw new Error(`the input atOnce is ${given}, not a whole number from 1`);
  }
  return atOnce;
}

/** The input `name`, or an error naming it. */
function inputOf(inputs: Readonly<Record<string, string>>, name: string): string {
  const value = (inputs[name] ?? '').trim();
  if (value === '') throw new Error(`the input ${name} is missing`);
  return value;
}

/** The plan the run builds, read again, or an error when it changed since it was claimed. */
async function planOf(
  puni: PuniBuildSdk,
  state: Shape,
  env: PuniServiceCallEnv,
): Promise<PuniBuildPlanRecord> {
  if (state.plan === undefined) throw new Error('the plan was never claimed');
  const read = await puni.build.readPlan(state.plan.path, env);
  if (buildDigest(read.document) !== state.plan.digest) {
    throw new Error(`the plan at ${read.path} changed since the build claimed it`);
  }
  return read;
}

/**
 * `build`: builds an accepted, current plan of form 2. It claims the plan's digest once: a
 * confirmed plan starts and moves to `030-in-progress`, one in progress resumes, a completed one
 * answers its build report. Its leaves run by their dependencies, `atOnce` at a time (4 by
 * default), each by a fresh agent in a worktree of its own with pushing forbidden; puni takes a
 * leaf only as `takeLeaf` allows and delivers taken leaves one at a time. Then the plan's final
 * review must be filed by a `review` run of its own, of the base's revision, and pass, as
 * `judgeFinalReview` says; the build does not run it, but blocks naming what to run. The whole
 * gate runs on the final revision; when the base moved since the review, the review step runs
 * again. Last, the build report, an `assessment` naming the plan's digest, the run and the final
 * review's record, is filed as the plan moves to `040-completed`, in one commit. A leaf that waits
 * for the owner, or a review or gate that does not pass, blocks its step; `next` runs it again.
 */
export const buildWorkflow: PuniGraphWorkflow<PuniBuildSdk> = {
  name: 'build',
  description:
    'Build an accepted plan: its leaves by agents in worktrees, the final review, the whole gate, then the build report.',
  inputs: {
    plan: { description: 'The plan record, by its path or name in the records repository.' },
    journal: {
      description: 'Where the build keeps what became of each leaf, outside the checkout.',
    },
    atOnce: { description: 'How many leaves run at once (default: 4).', optional: true },
  },
  build: (puni) =>
    new StateGraph(BuildState)
      .addNode(
        ...runTask<Shape, Update>('claim', {
          run: async ({ puniInputs }, env) => {
            atOnceOf(puniInputs);
            const read = await puni.build.readPlan(inputOf(puniInputs, 'plan'), env);
            const claimed = claimOf(read.document, read.status);
            if ('problem' in claimed) throw new Error(claimed.problem);
            if (read.unbuildable.length > 0) {
              throw new Error(`the plan cannot be built: ${read.unbuildable.join('; ')}`);
            }
            const digest = buildDigest(read.document);
            if (claimed.claim === 'answer') {
              const report = await puni.build.findReport(digest, env);
              if (report === undefined) {
                throw new Error(
                  `the plan at ${read.path} is completed, but no build report names its digest`,
                );
              }
              return { plan: { path: read.path, digest }, filed: report };
            }
            const held = await puni.build.claim(digest, inputOf(puniInputs, 'journal'), env);
            if (held !== undefined) throw new Error(held);
            const path =
              claimed.claim === 'start'
                ? await puni.build.moveTo(read.path, '030-in-progress', env)
                : read.path;
            return { plan: { path, digest } };
          },
        }),
      )
      .addNode(
        ...roundsTask<Shape, Update>('leaves', {
          run: async (state, env, rounds) => {
            const { document } = await planOf(puni, state, env);
            const atOnce = atOnceOf(state.puniInputs);
            const journal = inputOf(state.puniInputs, 'journal');
            const ports = await puni.build.leaves(
              document,
              state.plan?.digest ?? '',
              journal,
              env,
              rounds,
            );
            const { report, taken } = await buildLeaves(
              document.plan,
              { atOnce, login: atOnce },
              ports,
            );
            const open = [
              ...report.owner.map((number) => `${number} waits for the owner`),
              ...report.pending.map((pull) => `${pull} waits for the owner to merge it`),
              ...report.blocked.map(({ number }) => `${number} may have ended; look at it`),
              ...report.waiting.map((number) => `${number} waits for those`),
            ];
            if (open.length > 0) blockTask(`not every leaf is delivered: ${open.join(', ')}`);
            const leaves = leavesOf(document.plan.workItems);
            return {
              taken: leaves.flatMap(({ number }) => {
                const one = taken.get(number);
                return one === undefined ? [] : [one];
              }),
            };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('review', {
          run: async (state, env) => {
            const { document } = await planOf(puni, state, env);
            const review = await puni.build.review(document, env);
            if ('missing' in review) blockTask(review.missing);
            if (review.problem !== undefined) {
              blockTask(`the final review ${review.record} does not pass: ${review.problem}`);
            }
            return { reviewed: { record: review.record, revision: review.revision } };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('gate', {
          run: async (_, env) => {
            const gate = await puni.build.gate(env);
            if ('failure' in gate)
              blockTask(`the whole gate fails on the final revision: ${gate.failure}`);
            return { revision: gate.revision };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('report', {
          run: async (state, env) => {
            const { path, document } = await planOf(puni, state, env);
            const report: PuniBuildReport = {
              schema: 'puni.assessment/3',
              run: runLinkOf(env),
              plan: { path, digest: state.plan?.digest ?? '' },
              gate: { revision: state.revision ?? '', passed: true },
              review: {
                record: state.reviewed?.record ?? '',
              },
              leaves: (state.taken ?? []).map((leaf) => ({
                number: leaf.number,
                ...(leaf.commits === undefined ? {} : { commits: leaf.commits }),
                ...(leaf.cited === undefined ? {} : { cited: leaf.cited }),
                tests: leaf.tests,
                docs: leaf.docs,
                scores: leaf.scores,
                points: leaf.points,
                docsNone: leaf.docsNone,
              })),
            };
            const problem = judgeBuildReport(document, path, report);
            if (problem !== undefined)
              throw new Error(`the build report is incomplete: ${problem}`);
            return { filed: await puni.build.complete(path, report, env) };
          },
        }),
      )
      .addEdge(START, 'claim')
      .addConditionalEdges('claim', ({ filed }) => (filed === undefined ? 'leaves' : END), [
        'leaves',
        END,
      ])
      .addEdge('leaves', 'review')
      .addEdge('review', 'gate')
      .addConditionalEdges(
        'gate',
        ({ revision, reviewed }) => (revision === reviewed?.revision ? 'report' : 'review'),
        ['report', 'review'],
      )
      .addEdge('report', END),
};
