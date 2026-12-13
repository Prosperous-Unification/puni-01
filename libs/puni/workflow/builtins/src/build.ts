import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  type PuniLeafBuildPorts,
  buildDigest,
  buildLeaves,
  claimOf,
  judgeBuildReport,
  type PuniTakenLeaf,
  waitingText,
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
  createRoundsTask,
  createTask,
} from '@puni-monorepo/shared-workflow';
import { lastValueChannel } from './closing';
import {
  PuniWorkflowInputInvalid,
  PuniRunStateMissing,
  PuniPlanUnbuildable,
  PuniBuildStepFailed,
} from './failures';

type BuiltPlan = Extract<PuniPlanForm2, { plan: unknown }>;

export interface PuniBuildPlanRecord {
  readonly path: string;
  readonly status: PuniRecordStatus;
  readonly document: BuiltPlan;
  readonly unbuildable: readonly string[];
}

export type PuniFinalReview =
  | {
      readonly revision: string;
      readonly record: string;
      readonly problem?: string | undefined;
    }
  | { readonly revision: string; readonly missing: string };

export interface PuniBuildSdk {
  readonly build: PuniBuildHost;
}

/** A completed plan can answer a new or resumed build once its original report is verified on the records remote. */
export interface PuniBuildHost {
  readPlan(path: string, env: PuniServiceCallEnv): Promise<PuniBuildPlanRecord>;
  /** Answers why not when another run holds `digest`. */
  claim(digest: string, journal: string, env: PuniServiceCallEnv): Promise<string | undefined>;
  moveTo(path: string, status: PuniRecordStatus, env: PuniServiceCallEnv): Promise<string>;
  /** Reuses a published build despite a stale checkout, or retries the saved completion commit. */
  publishSavedReport(
    path: string,
    digest: string,
    env: PuniServiceCallEnv,
  ): Promise<string | undefined>;
  leaves(
    plan: BuiltPlan,
    digest: string,
    journal: string,
    env: PuniServiceCallEnv,
    rounds: PuniTaskRounds,
  ): Promise<PuniLeafBuildPorts>;
  review(plan: BuiltPlan, env: PuniServiceCallEnv): Promise<PuniFinalReview>;
  gate(env: PuniServiceCallEnv): Promise<PuniOrFailure<{ readonly revision: string }>>;
  complete(path: string, report: PuniBuildReport, env: PuniServiceCallEnv): Promise<string>;
}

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

const defaultAtOnce = 4;

function atOnceOf(inputs: Readonly<Record<string, string>>): number {
  const given = inputs['atOnce'] ?? String(defaultAtOnce);
  const atOnce = Number(given);
  if (!Number.isInteger(atOnce) || atOnce < 1) {
    throw new PuniWorkflowInputInvalid({
      details: { reason: `the input atOnce is ${given}, not a whole number from 1` },
    });
  }
  return atOnce;
}

function inputOf(inputs: Readonly<Record<string, string>>, name: string): string {
  const value = (inputs[name] ?? '').trim();
  if (value === '')
    throw new PuniWorkflowInputInvalid({ details: { reason: `the input ${name} is missing` } });
  return value;
}

function claimedPlan(state: Shape): NonNullable<Shape['plan']> {
  if (state.plan === undefined)
    throw new PuniRunStateMissing({ details: { reason: 'the plan was never claimed' } });
  return state.plan;
}

function reachedRevision(state: Shape): string {
  if (state.revision === undefined)
    throw new PuniRunStateMissing({
      details: { reason: 'the final gate left no revision to report' },
    });
  return state.revision;
}

function reviewedRecord(state: Shape): string {
  if (state.reviewed === undefined)
    throw new PuniRunStateMissing({
      details: { reason: 'the final review left no record to report' },
    });
  return state.reviewed.record;
}

async function planOf(
  puni: PuniBuildSdk,
  state: Shape,
  env: PuniServiceCallEnv,
): Promise<PuniBuildPlanRecord> {
  const plan = claimedPlan(state);
  const read = await puni.build.readPlan(plan.path, env);
  if (buildDigest(read.document) !== plan.digest) {
    throw new PuniPlanUnbuildable({
      details: { reason: `the plan at ${read.path} changed since the build claimed it` },
    });
  }
  return read;
}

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
        ...createTask<Shape, Update>('claim', {
          run: async ({ puniInputs }, env) => {
            atOnceOf(puniInputs);
            const read = await puni.build.readPlan(inputOf(puniInputs, 'plan'), env);
            const claimed = claimOf(read.document, read.status);
            if ('problem' in claimed)
              throw new PuniPlanUnbuildable({ details: { reason: claimed.problem } });
            if (read.unbuildable.length > 0) {
              throw new PuniPlanUnbuildable({
                details: { reason: `the plan cannot be built: ${read.unbuildable.join('; ')}` },
              });
            }
            const digest = buildDigest(read.document);
            const report = await puni.build.publishSavedReport(read.path, digest, env);
            if (report !== undefined) return { plan: { path: read.path, digest }, filed: report };
            if (claimed.claim === 'answer') {
              throw new PuniPlanUnbuildable({
                details: {
                  reason: `the plan at ${read.path} is completed, but no build report names its digest`,
                },
              });
            }
            const held = await puni.build.claim(digest, inputOf(puniInputs, 'journal'), env);
            if (held !== undefined) throw new PuniPlanUnbuildable({ details: { reason: held } });
            const path =
              claimed.claim === 'start'
                ? await puni.build.moveTo(read.path, '030-in-progress', env)
                : read.path;
            return { plan: { path, digest } };
          },
        }),
      )
      .addNode(
        ...createRoundsTask<Shape, Update>('leaves', {
          run: async (state, env, rounds) => {
            const { document } = await planOf(puni, state, env);
            const atOnce = atOnceOf(state.puniInputs);
            const journal = inputOf(state.puniInputs, 'journal');
            const ports = await puni.build.leaves(
              document,
              claimedPlan(state).digest,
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
              ...report.waiting.map(waitingText),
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
        ...createTask<Shape, Update>('review', {
          // The gate sends the build back to review when the revision moved since the last one; a
          // base that keeps moving blocks the run at the bound, and the next step reviews again.
          visits: 100,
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
        ...createTask<Shape, Update>('gate', {
          run: async (_, env) => {
            const gate = await puni.build.gate(env);
            if ('failure' in gate)
              blockTask(`the whole gate fails on the final revision: ${gate.failure}`);
            return { revision: gate.revision };
          },
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('report', {
          run: async (state, env) => {
            const { path, document } = await planOf(puni, state, env);
            const report: PuniBuildReport = {
              schema: 'puni.assessment/4',
              run: runLinkOf(env),
              plan: { path, digest: claimedPlan(state).digest },
              gate: { revision: reachedRevision(state), passed: true },
              review: {
                record: reviewedRecord(state),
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
              throw new PuniBuildStepFailed({
                details: { reason: `the build report is incomplete: ${problem}` },
              });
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
