import { Annotation } from '@langchain/langgraph';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PuniPlanSettings, PuniResolvedSettings } from '@puni-monorepo/shared-planning';
import {
  calibratePoints,
  leakIn,
  mayRedo,
  openPoints,
  planConfidence,
  planCriteria,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  settlePoints,
} from '@puni-monorepo/shared-points';
import {
  maskPlanNumbers,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
  type PuniRecordRef,
  type PuniStoredAcceptance,
  type PuniStoredReview,
  withoutPlanNumbers,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import {
  type PuniGraphTask,
  puniChannels,
  type PuniState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  type PuniRoundStamp,
} from '@puni-monorepo/shared-workflow';
import {
  closingChannels,
  type PuniClosingSdk,
  type PuniFiledIn,
  filedIn,
  requireKept,
  lastValueChannel,
  type PuniRunFiling,
  type PuniClosingRunRepositories,
} from './closing';
import { renderPlanForm2 } from './plan-form-2-body';
import { asksAgain, type PuniPlanSize, sizeOf, planSizes } from './plan-size';
import { pointChannels } from './point-tasks';
import {
  hostRoots,
  judgeFiling,
  refuseReply,
  refuseLeak,
  type PuniStampedCall,
  stampOf,
} from './reply-round';

/** A problem `navigator plan judge` finds. */
export interface PuniPlanJudgeProblem {
  readonly code: string;
  readonly reason: string;
}

/**
 * The part of the `puni.*` SDK `plan` calls, by the shape it relies on, among it the current plans
 * it may supersede, and the review templates it loads the stress template from. Its plan judge is
 * given what the plan replaces, so a draft that does not account for a replaced plan is refused
 * before its owner accepts it. The app binds the workflow to the real SDK, so the compiler checks
 * that SDK has this shape.
 */
export interface PuniPlanSdk {
  readonly burokrat: PuniClosingSdk['burokrat'] & {
    readonly record: {
      readonly current: (
        call: PuniServiceCall<{
          readonly repository: PuniFiledIn;
          readonly run: string;
          readonly kind: 'plan';
        }>,
      ) => Promise<{
        readonly output: readonly { readonly ref: PuniRecordRef; readonly path: string }[];
      }>;
    };
  };
  readonly navigator: {
    readonly planning: {
      readonly pin: {
        readonly plan: PuniStampedCall<
          { readonly settings?: string | undefined; readonly set?: string | undefined },
          {
            readonly commit: string;
            readonly repositories: PuniClosingRunRepositories;
            readonly settings: PuniResolvedSettings<PuniPlanSettings>;
          }
        >;
      };
      readonly look: PuniStampedCall<
        {
          readonly repositories: PuniClosingRunRepositories;
          readonly commit: string;
          readonly branches?: boolean;
        },
        { readonly head: string; readonly tree: string; readonly missing: readonly string[] }
      >;
    };
    readonly plan: {
      readonly judge: PuniStampedCall<
        {
          readonly plan: PuniPlanForm2Draft;
          readonly points: PuniPlanForm2['points'];
          readonly maxDays: number;
          readonly replaces: PuniPlanForm2['replaces'];
        },
        { readonly problems: readonly PuniPlanJudgeProblem[] }
      >;
    };
  };
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly reviewTemplates: {
    load(root: string, id: string): { readonly criteria: readonly PuniWorkflowPointCriterion[] };
  };
}

/** A channel that keeps every value written to it, in order. */
const appended = <Value>() =>
  Annotation<readonly Value[]>({
    reducer: (current, added) => [...current, ...added],
    default: () => [],
  });

/** A reply's stamp, before the record gives it an id. */
type Stamp = Omit<PuniPlanForm2['rounds'][number], 'id'>;

/**
 * `plan`'s state: puni's channels, the points, those of `closing`, and what the run pinned, found,
 * drafted and was told: the facts, the stress template's criteria, who wrote the points, how many
 * rounds its owner was asked, the size its owner set, the draft, the digest of the design its owner
 * approved, whether the stress review ran, the feedback, the reviews, the stamps, and when its
 * current node was reached.
 */
export const PuniPlanState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...closingChannels,
  commit: lastValueChannel<string>(),
  run: lastValueChannel<{ readonly id: string; readonly startedAt: string }>(),
  settings: lastValueChannel<PuniResolvedSettings<PuniPlanSettings>>(),
  stressCriteria: lastValueChannel<readonly PuniWorkflowPointCriterion[]>(),
  replaces: lastValueChannel<readonly PuniRecordRef[]>(),
  facts: lastValueChannel<readonly string[]>(),
  asked: lastValueChannel<number>(),
  chosenSize: lastValueChannel<PuniPlanSize>(),
  proposal: lastValueChannel<PuniPlanForm2Draft>(),
  approvedDesign: lastValueChannel<string>(),
  stressed: lastValueChannel<boolean>(),
  feedback: lastValueChannel<string>(),
  reviews: appended<PuniStoredReview>(),
  rounds: appended<Stamp>(),
  reachedAt: lastValueChannel<string>(),
});
/** The state of a run of `plan`. */
export type PuniPlanRunState = typeof PuniPlanState.State;
/** What a step of `plan` writes. */
export type PuniPlanRunUpdate = Partial<PuniPlanRunState>;
/** A node of `plan`. */
export type PuniPlanRunNode = PuniGraphTask<
  PuniPlanRunState,
  PuniPlanRunUpdate | Partial<PuniState>
>;

/**
 * Raised when a route or a judge changes what a run in flight would do. 5: an abandoned plan is
 * filed without its draft, so the review judge files something else than it did at 4.
 */
export const planRunRevision = 5;

/** The ids of `criteria`. */
export const idsOf = (criteria: readonly PuniWorkflowPointCriterion[]) =>
  criteria.map(({ id }) => id);

/** The values of the run's settings. */
export const valuesOf = ({ settings }: PuniPlanRunState) =>
  requireKept(settings, 'settings').values;

/** The size of the plan as it stands. */
export const sizeNow = (state: PuniPlanRunState): PuniPlanSize =>
  sizeOf(state.points, valuesOf(state).stress.ownerAt, state.chosenSize);

/** The digest of the draft, which a change seen in it names. */
export const draftDigest = ({ proposal }: Pick<PuniPlanRunState, 'proposal'>): string =>
  digestOfDraft(proposal ?? {});

/** The digest of the design of `proposal`, which a risky plan's owner approves. */
export const designDigest = (proposal: PuniPlanForm2Draft): string =>
  digestOfDraft(proposal.design);

/** Whether the next draft of a risky plan is its design alone: its owner has approved none yet. */
export function isDesignOnly(state: PuniPlanRunState): boolean {
  const { proposal } = state;
  if (!planSizes[sizeNow(state)].approveDesign) return false;
  if (proposal === undefined) return true;
  return proposal.workItems.length === 0 && state.approvedDesign !== designDigest(proposal);
}

/** The criteria any point of the plan may name: the plan's own, then the stress template's. */
export const criteriaOf = ({
  stressCriteria = [],
}: PuniPlanRunState): readonly PuniWorkflowPointCriterion[] => [
  ...planCriteria,
  ...stressCriteria.filter(({ id }) => !idsOf(planCriteria).includes(id)),
];

/** `points` with what the rules settle, under the run's settings. */
export function settlePlanPoints(
  points: readonly PuniWorkflowPoint[],
  state: PuniPlanRunState,
): readonly PuniWorkflowPoint[] {
  const { resolve, ownerAt, agentFrom, minImpact, minConfidence } = valuesOf(state).stress;
  return settlePoints(points, {
    resolve,
    ownerAt,
    agentFrom,
    minImpact,
    ...(minConfidence === undefined ? {} : { minConfidence }),
  });
}

/**
 * Where a run goes once a step has taken its reply and has nothing more of its own: unscored points
 * are scored, the owner is asked, the plan is drafted, a risky design is approved, its tasks are
 * drafted, chosen changes are made, the draft is stress-tested, and then it is filed under a waiver
 * or reviewed by its owner.
 */
export function nextNodeAfterStep(state: PuniPlanRunState): string {
  const { points, proposal, passes } = state;
  const size = sizeNow(state);
  if (points.some(({ impact }) => impact === undefined)) return 'score';
  if (asksAgain(points, state.asked ?? 0, size)) return 'ask';
  if (proposal === undefined) return 'draft';
  if (planSizes[size].approveDesign && state.approvedDesign !== designDigest(proposal)) {
    return 'design';
  }
  if (proposal.workItems.length === 0) return 'draft';
  if (mayRedo({ points, passes }, draftDigest(state), valuesOf(state).stress.rounds)) {
    return 'draft';
  }
  if (planSizes[size].stress && state.stressed !== true) return 'stress';
  const isWaived = valuesOf(state).acceptance === 'waived' && size !== 'risky';
  return isWaived && openPoints(points, draftDigest(state)).length === 0 ? 'waive' : 'review';
}

/** Every node {@link nextNodeAfterStep} may lead to. */
export const onwardTargets = ['score', 'ask', 'draft', 'design', 'stress', 'waive', 'review'];

/**
 * The record of the run, ended as `end` says at `at`, with the stamps `last` after those it kept.
 * Only an accepted plan holds its draft; an abandoned one holds why, with its points, reviews and
 * rounds. What files it takes the title, topics and summary from the draft in the run's state.
 */
export function documentOf(
  state: PuniPlanRunState,
  at: string,
  end:
    | { readonly outcome: 'accepted'; readonly acceptance: PuniStoredAcceptance }
    | { readonly outcome: 'abandoned'; readonly reason: string },
  last: readonly Stamp[],
): PuniPlanForm2 {
  const { points } = state;
  const rounds = [...state.rounds, ...last].map((stamp, index) => ({
    id: `S${String(index + 1)}`,
    ...stamp,
  }));
  const ended = {
    schema: 'puni.plan/3',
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

/** What the run files: `document`, frozen at `at`. */
export function filingOf(
  state: PuniPlanRunState,
  document: PuniPlanForm2,
  at: string,
): PuniRunFiling {
  const { title, topics, summary } = requireKept(state.proposal, 'draft').record;
  return {
    ...{ title, topics, summary, date: at.slice(0, 10), at },
    commit: requireKept(state.commit, 'commit').slice(0, 40),
    body: renderPlanForm2(document),
    document,
    predecessors: state.replaces ?? [],
  };
}

/** The verdict of a reply after which the run files `document`: refused when it holds what no record may. */
export function judgeFiled(
  state: PuniPlanRunState,
  document: PuniPlanForm2,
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

/** What a step's own judge is given beside the reply and the state. */
interface Turn {
  readonly env: PuniServiceCallEnv;
  readonly at: string;
  readonly stamp: Stamp;
  readonly made: PuniReplyOrigin;
  readonly roots: readonly string[];
}

/**
 * A reply judged where the run is pinned: the checkout must still be the run's, and the reply may
 * hold nothing a record may not; then `judge` decides. What it takes keeps the reply's stamp.
 */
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
    made: PuniRoundStamp,
  ): Promise<PuniReplyVerdict<PuniPlanRunUpdate>> => {
    const repositories = requireKept(state.repositories, 'repositories');
    const looked = await puni.navigator.planning.look({
      input: { repositories, commit: requireKept(state.commit, 'commit') },
      env,
    });
    const roots = hostRoots(repositories, env);
    const leak = leakIn({ reply: withoutPlanNumbers(reply) }, roots);
    if (leak !== undefined) return refuseLeak(leak);
    const at = looked.meta.finishedAt;
    const stamp = stampOf(node, state.reachedAt, looked, env, made, roots) as Stamp;
    const verdict = await judge(reply, state, { env, at, stamp, made: made.made, roots });
    return verdict.kind === 'accepted'
      ? { kind: 'accepted', update: { ...verdict.update, rounds: [stamp], reachedAt: at } }
      : verdict;
  };
}

/** A refusal of the problems `navigator plan judge` found, under their codes. */
export function refuseProblems(problems: readonly PuniPlanJudgeProblem[]) {
  const codes = [...new Set(problems.map(({ code }) => code))].join(' ');
  return refuseReply(codes, problems.map(({ code, reason }) => `${code}: ${reason}`).join('; '));
}

/** The codes of what a draft may still lack: its points are scored and settled after it. */
export const pointCodes = new Set([
  'point-without-options',
  'point-without-score',
  'point-without-resolution',
]);

/** A reply taken, with what it writes. */
export const acceptReply = (update: PuniPlanRunUpdate): PuniReplyVerdict<PuniPlanRunUpdate> => ({
  kind: 'accepted',
  update,
});

/** What the agents that judge the plan are shown of it. */
export const subjectOf = (state: PuniPlanRunState) => ({
  goal: state.puniInputs['goal'],
  facts: state.facts ?? [],
  ...(state.proposal === undefined ? {} : { draft: state.proposal }),
});

/** Why `values` cannot be the settings of `plan`: it names a setting only a plan of form 1 uses. */
export function unusedSettingProblem({ stress }: PuniPlanSettings): string | undefined {
  const named = (['enabled', 'runs'] as const).find((key) => stress[key] !== undefined);
  return named === undefined
    ? undefined
    : `the setting stress.${named} is not used by plan; take it out of the settings`;
}

/**
 * The current plans `given`, a comma-separated list of their paths, names, as the records remote of
 * `repositories` holds them.
 *
 * @throws Error naming a path that is no current plan.
 */
export async function replacedPlans(
  puni: PuniPlanSdk,
  given: string,
  repositories: PuniClosingRunRepositories,
  run: string,
  env: PuniServiceCallEnv,
): Promise<readonly PuniRecordRef[]> {
  const paths = given
    .split(',')
    .map((path) => path.trim())
    .filter((path) => path !== '');
  if (paths.length === 0) return [];
  const { output } = await puni.burokrat.record.current({
    input: { repository: filedIn(repositories), run, kind: 'plan' },
    env,
  });
  return paths.map((path) => {
    const found = output.find((plan) => plan.path === path || plan.ref.path === path);
    if (found === undefined) throw new Error(`${path} is not a current plan`);
    return found.ref;
  });
}
