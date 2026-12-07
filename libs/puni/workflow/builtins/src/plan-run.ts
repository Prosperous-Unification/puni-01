import { Annotation } from '@langchain/langgraph';
import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PlanSettings, ResolvedSettings } from '@puni-monorepo/shared-planning';
import {
  calibratePoints,
  needsOwner,
  leakIn,
  mayRedo,
  openPoints,
  planConfidence,
  planCriteria,
  type Point,
  type PointCriterion,
  type Reached,
  settlePoints,
} from '@puni-monorepo/shared-points';
import {
  maskPlanNumbers,
  type PlanForm2,
  type PlanForm2Draft,
  type RecordRef,
  type StoredAcceptance,
  type StoredReview,
  withoutPlanNumbers,
} from '@puni-monorepo/shared-records';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import {
  type GraphTask,
  puniChannels,
  type PuniState,
  type ReplyOrigin,
  type ReplyVerdict,
  type RoundStamp,
} from '@puni-monorepo/shared-workflow';
import {
  closingChannels,
  type ClosingSdk,
  type FiledIn,
  filedIn,
  kept,
  latest,
  type RunFiling,
  type RunRepositories,
} from './closing';
import { renderPlanForm2 } from './plan-form-2-body';
import { asksAgain, type PlanSize, sizeOf, sizes, stressOf } from './plan-size';
import { pointChannels } from './point-tasks';
import {
  hostRoots,
  judgeFiling,
  refused,
  refuseLeak,
  type StampedCall,
  stampOf,
} from './reply-round';

/** A problem `navigator plan judge` finds. */
export interface Problem {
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
export interface PlanSdk {
  readonly burokrat: ClosingSdk['burokrat'] & {
    readonly record: {
      readonly current: (
        call: ServiceCall<{
          readonly repository: FiledIn;
          readonly run: string;
          readonly kind: 'plan';
        }>,
      ) => Promise<{
        readonly output: readonly { readonly ref: RecordRef; readonly path: string }[];
      }>;
    };
  };
  readonly navigator: {
    readonly planning: {
      readonly pin: {
        readonly plan: StampedCall<
          { readonly settings?: string | undefined; readonly set?: string | undefined },
          {
            readonly commit: string;
            readonly repositories: RunRepositories;
            readonly settings: ResolvedSettings<PlanSettings>;
          }
        >;
      };
      readonly look: StampedCall<
        {
          readonly repositories: RunRepositories;
          readonly commit: string;
          readonly branches?: boolean;
        },
        { readonly head: string; readonly tree: string; readonly missing: readonly string[] }
      >;
    };
    readonly plan: {
      readonly judge: StampedCall<
        {
          readonly plan: PlanForm2Draft;
          readonly points: PlanForm2['points'];
          readonly maxDays: number;
          readonly replaces: PlanForm2['replaces'];
        },
        { readonly problems: readonly Problem[] }
      >;
    };
  };
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly reviewTemplates: {
    load(root: string, id: string): { readonly criteria: readonly PointCriterion[] };
  };
}

/** A channel that keeps every value written to it, in order. */
const appended = <Value>() =>
  Annotation<readonly Value[]>({
    reducer: (current, added) => [...current, ...added],
    default: () => [],
  });

/** A reply's stamp, before the record gives it an id. */
type Stamp = Omit<PlanForm2['rounds'][number], 'id'>;

/**
 * `plan`'s state: puni's channels, the points, those of `closing`, and what the run pinned, found,
 * drafted and was told: the facts, the stress template's criteria, who wrote the points, how many
 * rounds its owner was asked, the size its owner set, the draft, the digest of the design its owner
 * approved, whether the stress review ran, the feedback, the reviews, the stamps, and when its
 * current node was reached.
 */
export const PlanState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...closingChannels,
  commit: latest<string>(),
  run: latest<{ readonly id: string; readonly startedAt: string }>(),
  settings: latest<ResolvedSettings<PlanSettings>>(),
  stressCriteria: latest<readonly PointCriterion[]>(),
  replaces: latest<readonly RecordRef[]>(),
  facts: latest<readonly string[]>(),
  asked: latest<number>(),
  chosenSize: latest<PlanSize>(),
  proposal: latest<PlanForm2Draft>(),
  approvedDesign: latest<string>(),
  /** Points to look at again, since a point they relate to was decided anew: see `followChanges`. */
  flagged: latest<readonly Reached[]>(),
  stressed: latest<boolean>(),
  feedback: latest<string>(),
  reviews: appended<StoredReview>(),
  rounds: appended<Stamp>(),
  reachedAt: latest<string>(),
});
/** The state of a run of `plan`. */
export type Shape = typeof PlanState.State;
/** What a step of `plan` writes. */
export type Update = Partial<Shape>;
/** A node of `plan`. */
export type Task = GraphTask<Shape, Update | Partial<PuniState>>;

/**
 * Raised when a route or a judge changes what a run in flight would do. 7: a run whose settings
 * delegate the owner's decisions has its agents decide them, and its design is approved at review;
 * the settings may change when the owner is asked and which sizes are stress-tested.
 */
export const revision = 7;

/** Whether the settings of the run delegate the owner's decisions to its agents. */
export const isDelegated = (state: Shape): boolean => valuesOf(state).autonomy?.mode === 'delegate';

/**
 * Whether a delegated run has spent its `autonomy.budget.hours`: the last reply it took was
 * stamped that long after the run started. It reads the run's state, never the clock, so a replay
 * routes as the first pass did.
 */
export function isBudgetSpent(state: Shape): boolean {
  const hours = isDelegated(state) ? valuesOf(state).autonomy?.budget?.hours : undefined;
  const { run, reachedAt } = state;
  if (hours === undefined || run === undefined || reachedAt === undefined) return false;
  return Date.parse(reachedAt) - Date.parse(run.startedAt) >= hours * 3_600_000;
}

/** The ids of `criteria`. */
export const idsOf = (criteria: readonly PointCriterion[]) => criteria.map(({ id }) => id);

/** The values of the run's settings. */
export const valuesOf = ({ settings }: Shape) => kept(settings, 'settings').values;

/** The size of the plan as it stands. */
export const sizeNow = (state: Shape): PlanSize =>
  sizeOf(state.points, valuesOf(state).stress.ownerAt, state.chosenSize);

/** The digest of the draft, which a change seen in it names. */
export const draftDigest = ({ proposal }: Pick<Shape, 'proposal'>): string =>
  digestOfDraft(proposal ?? {});

/** The digest of the design of `proposal`, which a risky plan's owner approves. */
export const designDigest = (proposal: PlanForm2Draft): string => digestOfDraft(proposal.design);

/** Whether the next draft of a risky plan is its design alone: its owner has approved none yet. */
export function isDesignOnly(state: Shape): boolean {
  const { proposal } = state;
  if (!sizes[sizeNow(state)].approveDesign || isDelegated(state)) return false;
  if (proposal === undefined) return true;
  return proposal.workItems.length === 0 && state.approvedDesign !== designDigest(proposal);
}

/** The criteria any point of the plan may name: the plan's own, then the stress template's. */
export const criteriaOf = ({ stressCriteria = [] }: Shape): readonly PointCriterion[] => [
  ...planCriteria,
  ...stressCriteria.filter(({ id }) => !idsOf(planCriteria).includes(id)),
];

/** `points` with what the rules settle, under the run's settings. */
export function settled(points: readonly Point[], state: Shape): readonly Point[] {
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
 * Why a run of `plan` goes where it goes next, once a step has taken its reply and has nothing more
 * of its own to do. Each reason names what is missing; {@link stageRoutes} maps it to the step that
 * supplies it. `delegated-points` stands for `owner-has-points` where the owner delegated their
 * decisions to the run's agents.
 */
export type StageReason =
  | 'unscored-points'
  | 'owner-has-points'
  | 'delegated-points'
  | 'no-draft'
  | 'design-not-approved'
  | 'tasks-not-drafted'
  | 'changes-to-make'
  | 'not-stress-tested'
  | 'waived'
  | 'owner-accepts';

/** The step each {@link StageReason} sends a run to, which the node `route` branches on. */
export const stageRoutes: Readonly<Record<StageReason, string>> = {
  'unscored-points': 'score',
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

/**
 * Why the run goes on as it does, checked in this order: unscored points are scored, the owner is
 * asked, the plan is drafted, a risky design is approved, its tasks are drafted, chosen changes are
 * made, the draft is stress-tested, and then it is filed under a waiver or reviewed by its owner.
 * Where the settings delegate the owner's decisions, the run's agents decide every point waiting
 * for the owner instead of asking, and a risky design is approved with the plan at review. Once
 * its budget is spent (see {@link isBudgetSpent}), a run with a drafted plan makes no more changes
 * and no stress test, and goes to review with what it has.
 */
export function nextStage(state: Shape): StageReason {
  const { points, proposal, passes } = state;
  const size = sizeNow(state);
  if (points.some(({ impact }) => impact === undefined)) return 'unscored-points';
  const delegated = isDelegated(state);
  if (delegated && points.some(needsOwner)) return 'delegated-points';
  const values = valuesOf(state);
  if (!delegated && asksAgain(points, state.asked ?? 0, size, values)) return 'owner-has-points';
  if (proposal === undefined) return 'no-draft';
  const approvesDesign = sizes[size].approveDesign && !delegated;
  if (approvesDesign && state.approvedDesign !== designDigest(proposal)) {
    return 'design-not-approved';
  }
  if (proposal.workItems.length === 0) return 'tasks-not-drafted';
  if (isBudgetSpent(state)) return 'owner-accepts';
  if (mayRedo({ points, passes }, draftDigest(state), valuesOf(state).stress.rounds)) {
    return 'changes-to-make';
  }
  if (stressOf(size, values) && state.stressed !== true) return 'not-stress-tested';
  const isWaived = valuesOf(state).acceptance === 'waived' && size !== 'risky';
  return isWaived && openPoints(points, draftDigest(state)).length === 0
    ? 'waived'
    : 'owner-accepts';
}

/**
 * The record of the run, ended as `end` says at `at`, with the stamps `last` after those it kept.
 * Only an accepted plan holds its draft; an abandoned one holds why, with its points, reviews and
 * rounds. What files it takes the title, topics and summary from the draft in the run's state.
 */
export function documentOf(
  state: Shape,
  at: string,
  end:
    | { readonly outcome: 'accepted'; readonly acceptance: StoredAcceptance }
    | { readonly outcome: 'abandoned'; readonly reason: string },
  last: readonly Stamp[],
): PlanForm2 {
  const { points } = state;
  const rounds = [...state.rounds, ...last].map((stamp, index) => ({
    id: `S${String(index + 1)}`,
    ...stamp,
  }));
  const ended = {
    schema: 'puni.plan/4',
    revision,
    run: { ...kept(state.run, 'run'), endedAt: at },
    replaces: state.replaces ?? [],
    reshaped: false,
    size: sizeNow(state),
    settings: kept(state.settings, 'settings'),
    rounds,
    reviews: state.reviews,
    points,
    confidence: planConfidence(points),
    calibration: calibratePoints(points),
  } as const;
  return end.outcome === 'accepted'
    ? { ...ended, ...end, plan: kept(state.proposal, 'draft') }
    : { ...ended, ...end };
}

/** What the run files: `document`, frozen at `at`. */
export function filingOf(state: Shape, document: PlanForm2, at: string): RunFiling {
  const { title, topics, summary } = kept(state.proposal, 'draft').record;
  return {
    ...{ title, topics, summary, date: at.slice(0, 10), at },
    commit: kept(state.commit, 'commit').slice(0, 40),
    body: renderPlanForm2(document),
    document,
    predecessors: state.replaces ?? [],
  };
}

/** The verdict of a reply after which the run files `document`: refused when it holds what no record may. */
export function judgeFiled(
  state: Shape,
  document: PlanForm2,
  at: string,
  update: Update,
  roots: readonly string[],
): ReplyVerdict<Update> {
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
  readonly env: Env;
  readonly at: string;
  readonly stamp: Stamp;
  readonly made: ReplyOrigin;
  readonly roots: readonly string[];
}

/**
 * A reply judged where the run is pinned: the checkout must still be the run's, and the reply may
 * hold nothing a record may not; then `judge` decides. What it takes keeps the reply's stamp.
 */
export function stamped<Reply>(
  puni: PlanSdk,
  node: string,
  judge: (
    reply: Reply,
    state: Shape,
    turn: Turn,
  ) => Promise<ReplyVerdict<Update>> | ReplyVerdict<Update>,
) {
  return async (
    reply: Reply,
    state: Shape,
    env: Env,
    made: RoundStamp,
  ): Promise<ReplyVerdict<Update>> => {
    const repositories = kept(state.repositories, 'repositories');
    const looked = await puni.navigator.planning.look({
      input: { repositories, commit: kept(state.commit, 'commit') },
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
export function refuseProblems(problems: readonly Problem[]) {
  const codes = [...new Set(problems.map(({ code }) => code))].join(' ');
  return refused(codes, problems.map(({ code, reason }) => `${code}: ${reason}`).join('; '));
}

/** The codes of what a draft may still lack: its points are scored and settled after it. */
export const pointCodes = new Set([
  'point-without-options',
  'point-without-score',
  'point-without-resolution',
]);

/** A reply taken, with what it writes. */
export const accept = (update: Update): ReplyVerdict<Update> => ({ kind: 'accepted', update });

/** What the agents that judge the plan are shown of it. */
export const subjectOf = (state: Shape) => ({
  goal: state.puniInputs['goal'],
  facts: state.facts ?? [],
  ...(state.proposal === undefined ? {} : { draft: state.proposal }),
});

/** Why `values` cannot be the settings of `plan`: it names a setting only a plan of form 1 uses. */
export function unusedSettingProblem({ stress }: PlanSettings): string | undefined {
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
  puni: PlanSdk,
  given: string,
  repositories: RunRepositories,
  run: string,
  env: Env,
): Promise<readonly RecordRef[]> {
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
