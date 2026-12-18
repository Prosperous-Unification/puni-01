import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { dispatchContextKey } from './plan-run';
import type { PuniPlanningSettingsResolver } from '@puni-monorepo/shared-planning';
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
  type PuniGraphTask,
  isProfileName,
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

type PuniBuildSettings = ReturnType<PuniPlanningSettingsResolver['resolveBuild']>;

export interface PuniBuildSdk {
  readonly build: PuniBuildHost;
}

/** A claim pins settings for leaf work and final review. A transfer names the expected owner.
 * A completed plan answers
 * a new or resumed build once its original report is verified on the records remote. */
export interface PuniBuildHost {
  readPlan(path: string, env: PuniServiceCallEnv): Promise<PuniBuildPlanRecord>;
  /** Returns the journaled settings, undefined when the journal has no settings pin, or the claim failure. */
  claim(
    digest: string,
    journal: string,
    env: PuniServiceCallEnv,
    presetInputs?: Readonly<Record<string, string>>,
    transfer?: { readonly expectedOwner: string },
  ): Promise<PuniBuildSettings | string | undefined>;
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
  review(
    plan: BuiltPlan,
    env: PuniServiceCallEnv,
    settings?: PuniBuildSettings,
  ): Promise<PuniFinalReview>;
  gate(env: PuniServiceCallEnv): Promise<PuniOrFailure<{ readonly revision: string }>>;
  complete(path: string, report: PuniBuildReport, env: PuniServiceCallEnv): Promise<string>;
}

const BuildState = Annotation.Root({
  ...puniChannels,
  plan: lastValueChannel<{
    readonly path: string;
    readonly digest: string;
    readonly settings?: PuniBuildSettings;
    readonly acceptedDigest?: string;
  }>(),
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

export function buildOverrides(inputs: Readonly<Record<string, string>>) {
  const set = inputs['settings-override'];
  if (inputs['atOnce'] === undefined) return set;
  const atOnce = Number(inputs['atOnce']);
  const json = parseJson(set ?? '{}');
  if ('problem' in json || !isRecord(json.value)) return set;
  const parsed = json.value;
  const leaves = Object.hasOwn(parsed, 'leaves') ? parsed['leaves'] : {};
  if (!isRecord(leaves)) return set;
  if ('runAtOnce' in leaves && leaves['runAtOnce'] !== atOnce)
    throw new PuniPlanUnbuildable({
      details: { reason: 'atOnce conflicts with leaves.runAtOnce' },
    });
  return JSON.stringify({ ...parsed, leaves: { ...leaves, runAtOnce: atOnce } });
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
  const acceptedDigest =
    'acceptedDigest' in read.document ? read.document.acceptedDigest : undefined;
  if (
    buildDigest(read.document) !== plan.digest ||
    ((read.document.schema === 'puni.plan/9' ||
      plan.settings !== undefined ||
      plan.acceptedDigest !== undefined) &&
      plan.acceptedDigest !== acceptedDigest) ||
    ('acceptedDigest' in read.document && 'problem' in claimOf(read.document, read.status))
  ) {
    throw new PuniPlanUnbuildable({
      details: { reason: `the plan at ${read.path} changed since the build claimed it` },
    });
  }
  return read;
}

/** Replace only the score mapping. The leaf worker and proving rounds keep their own profiles. */
function withBuildScorer([id, action, options]: PuniGraphTask<Shape, Update>): PuniGraphTask<
  Shape,
  Update
> {
  return [
    id,
    (state, config) => {
      const settings = state.plan?.settings;
      if (settings === undefined) return action(state, config);
      const name = settings.strictnessSettings.agentProfiles.score;
      const context: unknown = config.configurable?.[dispatchContextKey];
      if (!isRecord(context) || !isRecord(context['profiles']))
        throw new PuniBuildStepFailed({
          details: { reason: 'build needs its host profile registry' },
        });
      const { hints, profiles } = context['profiles'];
      const choice = context['choice'];
      const byHint = isRecord(choice) && isRecord(choice['byHint']) ? choice['byHint'] : {};
      const profile =
        byHint[name] ??
        (isRecord(hints) ? hints[name] : undefined) ??
        (isRecord(profiles) && Object.hasOwn(profiles, name) ? name : undefined);
      if (!isProfileName(profile)) {
        if (settings.provenance['agentProfiles.score'] !== 'default')
          throw new PuniBuildStepFailed({
            details: { reason: `unknown build scoring profile ${name}` },
          });
        return action(state, config);
      }
      if (!isRecord(choice)) return action(state, config);
      return action(state, {
        ...config,
        configurable: {
          ...config.configurable,
          [dispatchContextKey]: {
            ...context,
            choice: { ...choice, byHint: { ...byHint, score: profile } },
          },
        },
      });
    },
    options,
  ];
}

/** Claims the accepted plan and rechecks its versioned authority evidence when resuming delivery. */
export const buildWorkflow: PuniGraphWorkflow<PuniBuildSdk> = {
  name: 'build',
  description:
    'Build an accepted plan: its leaves by agents in worktrees, the final review, the whole gate, then the build report.',
  inputs: {
    plan: { description: 'The plan record, by its path or name in the records repository.' },
    journal: {
      description: 'Where the build keeps what became of each leaf, outside the checkout.',
    },
    strictness: { description: 'Build scrutiny (light, standard or strict).', optional: true },
    'settings-preset': {
      description: 'A committed nav/settings/build/<name>.json preset, default or quick.',
      optional: true,
    },
    'settings-override': {
      description: 'A JSON object of build settings merged over the preset.',
      optional: true,
    },
    atOnce: { description: 'Deprecated alias for leaves.runAtOnce.', optional: true },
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
            const usesPreset =
              'acceptedDigest' in read.document ||
              ['strictness', 'settings-preset', 'settings-override'].some(
                (name) => puniInputs[name] !== undefined,
              );
            const held = await puni.build.claim(
              digest,
              inputOf(puniInputs, 'journal'),
              env,
              usesPreset ? puniInputs : undefined,
            );
            if (typeof held === 'string')
              throw new PuniPlanUnbuildable({ details: { reason: held } });
            const path =
              claimed.claim === 'start'
                ? await puni.build.moveTo(read.path, '030-in-progress', env)
                : read.path;
            return {
              plan: {
                path,
                digest,
                ...(held && { settings: held }),
                ...('acceptedDigest' in read.document && {
                  acceptedDigest: read.document.acceptedDigest,
                }),
              },
            };
          },
        }),
      )
      .addNode(
        ...withBuildScorer(
          createRoundsTask<Shape, Update>('leaves', {
            run: async (state, env, rounds) => {
              const { document } = await planOf(puni, state, env);
              const { digest, settings } = claimedPlan(state);
              const atOnce =
                settings?.strictnessSettings.leaves.runAtOnce ?? atOnceOf(state.puniInputs);
              const journal = inputOf(state.puniInputs, 'journal');
              const ports = await puni.build.leaves(document, digest, journal, env, rounds);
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
        ),
      )
      .addNode(
        ...createTask<Shape, Update>('review', {
          // The gate sends the build back to review when the revision moved since the last one; a
          // base that keeps moving blocks the run at the bound, and the next step reviews again.
          visits: 100,
          run: async (state, env) => {
            const { document } = await planOf(puni, state, env);
            const review = await puni.build.review(document, env, claimedPlan(state).settings);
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
