import { Annotation } from '@langchain/langgraph';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PuniPlanDraftProblem } from '@puni-monorepo/shared-plan';
import type {
  PuniPlanningLook,
  PuniPlanningLookInput,
  PuniPlanningPin,
  PuniPlanningPinInput,
  PuniPlanSettings,
  PuniResolvedPlanningSettings,
} from '@puni-monorepo/shared-planning';
import {
  calibratePoints,
  delegatedForOwner,
  needsOwner,
  leakIn,
  mayRedo,
  openPoints,
  planConfidence,
  planCriteria,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  type PuniReachedPoint,
  settledPoints,
  withStatuses,
} from '@puni-monorepo/shared-points';
import {
  maskPlanNumbers,
  type PuniPlanForm2,
  type PuniPlanningDocument,
  type PuniPlanForm2Draft,
  type PuniRunFiling,
  type PuniRecordRef,
  type PuniRecordsRepository,
  type PuniRunLink,
  type PuniStoredAcceptance,
  type PuniStoredDraftReview,
  withoutPlanNumbers,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import {
  type PuniGraphTask,
  puniChannels,
  type PuniGraphChannelsState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  type PuniReplyStamp,
} from '@puni-monorepo/shared-workflow';
import { closingChannels, type PuniClosingSdk, requireKept, lastValueChannel } from './closing';
import { renderPlanForm2 } from './plan-form-2-body';
import { asksAgain, type PuniPlanSize, sizeOf, planSizes, isStressTested } from './plan-size';
import { stampedPoints } from './point-stamps';
import { pointChannels } from './point-tasks';
import {
  hostRoots,
  judgeFiling,
  refusedReply,
  refusedLeak,
  type PuniWorkflowSdkCallWithMeta,
  stampOf,
} from './reply-round';
import type { PuniPlanDueIdea } from './plan-ideas';
import { togetherChannels, togetherStage } from './together-state';

export interface PuniPlanSdk {
  readonly burokrat: PuniClosingSdk['burokrat'] & {
    readonly record: {
      readonly current: (
        call: PuniServiceCall<{
          readonly repository: PuniRecordsRepository;
          readonly run: string;
          readonly kind: 'plan' | 'idea';
        }>,
      ) => Promise<{
        readonly output: readonly { readonly ref: PuniRecordRef; readonly path: string }[];
      }>;
    };
  };
  readonly navigator: {
    readonly idea: {
      readonly due: (call: PuniServiceCall<{ readonly on?: string | undefined }>) => Promise<{
        readonly output: readonly PuniPlanDueIdea[];
      }>;
    };
    readonly planning: {
      readonly pin: {
        readonly plan: PuniWorkflowSdkCallWithMeta<
          PuniPlanningPinInput,
          Omit<PuniPlanningPin<PuniPlanSettings>, 'tree'>
        >;
      };
      readonly look: PuniWorkflowSdkCallWithMeta<PuniPlanningLookInput, PuniPlanningLook>;
    };
    readonly plan: {
      readonly judge: PuniWorkflowSdkCallWithMeta<
        {
          readonly plan: PuniPlanForm2Draft;
          readonly points: readonly PuniWorkflowPoint[];
          readonly maxDays: number;
          readonly replaces: PuniPlanForm2['replaces'];
        },
        { readonly problems: readonly PuniPlanDraftProblem[] }
      >;
    };
  };
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly reviewTemplates: {
    load(root: string, id: string): { readonly criteria: readonly PuniWorkflowPointCriterion[] };
  };
}

const appended = <Value>() =>
  Annotation<readonly Value[]>({
    reducer: (current, added) => [...current, ...added],
    default: () => [],
  });

type Stamp = Omit<PuniPlanForm2['rounds'][number], 'id'>;

export const PuniPlanRunStateAnnotation = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...closingChannels,
  ...togetherChannels,
  commit: lastValueChannel<string>(),
  run: lastValueChannel<PuniRunLink>(),
  settings: lastValueChannel<PuniResolvedPlanningSettings<PuniPlanSettings>>(),
  stressCriteria: lastValueChannel<readonly PuniWorkflowPointCriterion[]>(),
  replaces: lastValueChannel<readonly PuniRecordRef[]>(),
  dueIdeas: lastValueChannel<readonly PuniPlanDueIdea[]>(),
  carries: lastValueChannel<PuniRecordRef>(),
  ideasDue: lastValueChannel<string>(),
  facts: lastValueChannel<readonly string[]>(),
  asked: lastValueChannel<number>(),
  chosenSize: lastValueChannel<PuniPlanSize>(),
  proposal: lastValueChannel<PuniPlanForm2Draft>(),
  approvedDesign: lastValueChannel<string>(),
  flagged: lastValueChannel<readonly PuniReachedPoint[]>(),
  stressed: lastValueChannel<boolean>(),
  feedback: lastValueChannel<string>(),
  reviews: appended<PuniStoredDraftReview>(),
  /** The titles of the points dropped under the low-impact points limit. */
  dropped: appended<string>(),
  rounds: appended<Stamp>(),
  reachedAt: lastValueChannel<string>(),
});
export type PuniPlanRunState = typeof PuniPlanRunStateAnnotation.State;
export type PuniPlanRunUpdate = Partial<PuniPlanRunState>;
export type PuniPlanRunTask = PuniGraphTask<
  PuniPlanRunState,
  PuniPlanRunUpdate | Partial<PuniGraphChannelsState>
>;

/** Raised when a route or a judge changes what a run in flight would do. */
export const planRunRevision = 15;

/** A run made together decides for the person only once its interview has nothing left to do. */
export const isDelegated = (state: PuniPlanRunState): boolean =>
  valuesOf(state).autonomy?.mode === 'delegate' && togetherStage(state) === undefined;

/** Reads the run's state, never the clock, so a replay routes as the first pass did. */
export function isBudgetSpent(state: PuniPlanRunState): boolean {
  const hours = isDelegated(state) ? valuesOf(state).autonomy?.budget?.hours : undefined;
  const { run, reachedAt } = state;
  if (hours === undefined || run === undefined || reachedAt === undefined) return false;
  return Date.parse(reachedAt) - Date.parse(run.startedAt) >= hours * 3_600_000;
}

export const idsOf = (criteria: readonly PuniWorkflowPointCriterion[]) =>
  criteria.map(({ id }) => id);

export const valuesOf = ({ settings }: PuniPlanRunState) =>
  requireKept(settings, 'settings').values;

export const sizeNow = (state: PuniPlanRunState): PuniPlanSize =>
  sizeOf(state.points, valuesOf(state).stress.ownerAt, state.chosenSize);

export const planRunDraftDigest = ({ proposal }: Pick<PuniPlanRunState, 'proposal'>): string =>
  digestOfDraft(proposal ?? {});

export const designDigest = (proposal: PuniPlanForm2Draft): string =>
  digestOfDraft(proposal.design);

export function isDesignOnly(state: PuniPlanRunState): boolean {
  const { proposal } = state;
  if (!planSizes[sizeNow(state)].approvesDesign || isDelegated(state)) return false;
  if (proposal === undefined) return true;
  return proposal.workItems.length === 0 && state.approvedDesign !== designDigest(proposal);
}

export const criteriaOf = ({
  stressCriteria = [],
}: PuniPlanRunState): readonly PuniWorkflowPointCriterion[] => [
  ...planCriteria,
  ...stressCriteria.filter(({ id }) => !idsOf(planCriteria).includes(id)),
];

export function settledPlanPoints(
  points: readonly PuniWorkflowPoint[],
  state: PuniPlanRunState,
): readonly PuniWorkflowPoint[] {
  const { resolve, ownerAt, agentFrom, minImpact, minConfidence } = valuesOf(state).stress;
  return settledPoints(points, {
    resolve,
    ownerAt,
    agentFrom,
    minImpact,
    ...(minConfidence === undefined ? {} : { minConfidence }),
  });
}

/** Why a run goes where {@link stageRoutes} sends it; from `answers-to-follow` to `yes-awaited` they come only from the interview of a run made together, before the person's yes. */
export type PuniPlanStageReason =
  | 'unscored-points'
  | 'answers-to-follow'
  | 'change-to-follow'
  | 'questions-to-ask'
  | 'mockup-to-make'
  | 'yes-awaited'
  | 'owner-has-points'
  | 'delegated-points'
  | 'no-draft'
  | 'design-not-approved'
  | 'tasks-not-drafted'
  | 'changes-to-make'
  | 'not-stress-tested'
  | 'waived'
  | 'owner-accepts';

export const stageRoutes: Readonly<Record<PuniPlanStageReason, string>> = {
  'unscored-points': 'score',
  'answers-to-follow': 'follow',
  'change-to-follow': 'follow',
  'questions-to-ask': 'ask',
  'mockup-to-make': 'mockup',
  'yes-awaited': 'feel',
  'owner-has-points': 'ask',
  'delegated-points': 'delegate',
  'no-draft': 'draft',
  'design-not-approved': 'design',
  'tasks-not-drafted': 'draft',
  'changes-to-make': 'draft',
  'not-stress-tested': 'stress',
  waived: 'waive',
  'owner-accepts': 'review',
};

/** The owner's last word at review sent the draft back: a spent budget still drafts what they decided. */
const isSentBack = ({ reviews }: PuniPlanRunState): boolean => reviews.at(-1)?.verdict === 'revise';

export function nextStage(state: PuniPlanRunState): PuniPlanStageReason {
  const { points, proposal, passes } = state;
  const size = sizeNow(state);
  if (points.some(({ impact }) => impact === undefined)) return 'unscored-points';
  const together = togetherStage(state);
  if (together !== undefined) return together;
  const delegated = isDelegated(state);
  if (delegated && points.some(needsOwner)) return 'delegated-points';
  const values = valuesOf(state);
  if (!delegated && asksAgain(points, state.asked ?? 0, size, values)) return 'owner-has-points';
  if (proposal === undefined) return 'no-draft';
  const approvesDesign = planSizes[size].approvesDesign && !delegated;
  if (approvesDesign && state.approvedDesign !== designDigest(proposal)) {
    return 'design-not-approved';
  }
  if (proposal.workItems.length === 0) return 'tasks-not-drafted';
  const redo = mayRedo({ points, passes }, planRunDraftDigest(state), values.stress.rounds);
  if (isBudgetSpent(state) && !(redo && isSentBack(state))) return 'owner-accepts';
  if (redo) return 'changes-to-make';
  if (isStressTested(size, values) && state.stressed !== true) return 'not-stress-tested';
  const isWaived =
    values.acceptance === 'waived' &&
    size !== 'risky' &&
    delegatedForOwner(points, values.autonomy?.accept).length === 0;
  return isWaived && openPoints(points, planRunDraftDigest(state)).length === 0
    ? 'waived'
    : 'owner-accepts';
}

/** The ended form-2 document kept by this run. */
export function documentOf(
  state: PuniPlanRunState,
  at: string,
  end:
    | { readonly outcome: 'accepted'; readonly acceptance: PuniStoredAcceptance }
    | { readonly outcome: 'abandoned'; readonly reason: string },
  last: readonly Stamp[],
): PuniPlanningDocument {
  const points = withStatuses(
    state.points,
    end.outcome === 'accepted' ? planRunDraftDigest(state) : undefined,
  );
  const rounds = [...state.rounds, ...last].map((stamp, index) => ({
    id: `S${String(index + 1)}`,
    ...stamp,
  }));
  const ended = {
    schema: 'puni.plan/7',
    revision: planRunRevision,
    run: { ...requireKept(state.run, 'run'), endedAt: at },
    replaces: state.replaces ?? [],
    reshaped: false,
    size: sizeNow(state),
    settings: requireKept(state.settings, 'settings'),
    rounds,
    reviews: state.reviews,
    points,
    confidence: planConfidence(points),
    calibration: calibratePoints(points),
  } as const;
  return end.outcome === 'accepted'
    ? { ...ended, ...end, plan: requireKept(state.proposal, 'draft') }
    : { ...ended, ...end };
}

/** The record candidate for a workflow that reached an outcome. */
export function filingOf(
  state: PuniPlanRunState,
  document: PuniPlanningDocument,
  at: string,
): PuniRunFiling {
  const { title, topics, summary } = requireKept(state.proposal, 'draft').record;
  return {
    ...{ title, topics, summary, date: at.slice(0, 10), at },
    commit: requireKept(state.commit, 'commit').slice(0, 40),
    body: renderPlanForm2(document),
    document,
    predecessors: state.replaces ?? [],
    ...(state.carries === undefined ? {} : { completes: [state.carries] }),
  };
}

/** Checks the draft and its references before the workflow files its outcome. */
export function judgePlanFiling(
  state: PuniPlanRunState,
  document: PuniPlanningDocument,
  at: string,
  update: PuniPlanRunUpdate,
  roots: readonly string[],
): PuniReplyVerdict<PuniPlanRunUpdate> {
  const filing = filingOf(state, document, at);
  const checked = {
    ...filing,
    document: withoutPlanNumbers(document),
    body: maskPlanNumbers(filing.body.split('\n'), document).join('\n'),
  };
  return judgeFiling(update, filing, checked, roots);
}

interface Turn {
  readonly env: PuniServiceCallEnv;
  readonly at: string;
  readonly stamp: Stamp;
  readonly made: PuniReplyOrigin;
  readonly roots: readonly string[];
}

export function judgeAtRunPin<Reply>(
  puni: PuniPlanSdk,
  node: string,
  judge: (
    reply: Reply,
    state: PuniPlanRunState,
    turn: Turn,
  ) => Promise<PuniReplyVerdict<PuniPlanRunUpdate>> | PuniReplyVerdict<PuniPlanRunUpdate>,
) {
  return async (
    reply: Reply,
    state: PuniPlanRunState,
    env: PuniServiceCallEnv,
    made: PuniReplyStamp,
  ): Promise<PuniReplyVerdict<PuniPlanRunUpdate>> => {
    const repositories = requireKept(state.repositories, 'repositories');
    const looked = await puni.navigator.planning.look({
      input: { repositories, commit: requireKept(state.commit, 'commit') },
      env,
    });
    const roots = hostRoots(repositories, env);
    const leak = leakIn({ reply: withoutPlanNumbers(reply) }, roots);
    if (leak !== undefined) return refusedLeak(leak);
    const at = looked.meta.finishedAt;
    const stamp = stampOf(node, state.reachedAt, looked, env, made, roots) as Stamp;
    const verdict = await judge(reply, state, { env, at, stamp, made: made.made, roots });
    return verdict.kind === 'accepted'
      ? {
          kind: 'accepted',
          update: {
            ...verdict.update,
            ...stampedPoints(
              state,
              verdict.update,
              planRunDraftDigest({ proposal: verdict.update.proposal ?? state.proposal }),
            ),
            rounds: [stamp],
            reachedAt: at,
          },
        }
      : verdict;
  };
}

export function refusedProblems(problems: readonly PuniPlanDraftProblem[]) {
  const codes = [...new Set(problems.map(({ code }) => code))].join(' ');
  return refusedReply(codes, problems.map(({ code, reason }) => `${code}: ${reason}`).join('; '));
}

/** A draft may still lack these: its points are scored and settled after it. */
export const pointCodes = new Set([
  'point-without-options',
  'point-without-score',
  'point-without-resolution',
]);

export const acceptReply = (update: PuniPlanRunUpdate): PuniReplyVerdict<PuniPlanRunUpdate> => ({
  kind: 'accepted',
  update,
});

export const subjectOf = (state: PuniPlanRunState) => ({
  goal: state.puniInputs['goal'],
  facts: state.facts ?? [],
  ...(state.proposal === undefined ? {} : { draft: state.proposal }),
});

export function unusedSettingProblem({ stress }: PuniPlanSettings): string | undefined {
  const named = (['enabled', 'runs'] as const).find((key) => stress[key] !== undefined);
  return named === undefined
    ? undefined
    : `the setting stress.${named} is not used by plan; take it out of the settings`;
}
