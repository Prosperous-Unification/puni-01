import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import {
  proofIdentity,
  verificationOf,
  subjectOf,
  policyOf,
  sizeNow,
  valuesOf,
  requiresOwnerDecision,
  discoveryLimit,
} from './plan-size';
import { performPoints } from './point-tasks';
import { refusePlan } from './failures';
import { Command, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { createAgentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { requireKept } from './closing';
import { refusedReply } from './reply-round';
import { riskyFrom } from '@puni-monorepo/shared-plan';
import {
  relationsOf,
  pointsWith,
  changesToMake,
  findInput,
  findReplySchema,
  takeChecks,
  takeFound,
  verifyInput,
  verifyReplySchema,
  openPoints,
  type PuniWorkflowPoint,
  withStatuses,
} from '@puni-monorepo/shared-points';
import {
  acceptReply,
  judgeAtRunPin,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  type PuniPlanSdk,
  planRunDraftDigest,
  type PuniPlanRunState,
  criteriaOf,
  planDispatchConfig,
  dispatchContextKey,
} from './plan-run';

/** The review limits of a run whose settings leave them out: see `review` in the plan settings. */
const planReviewLimits = {
  lowImpactPointsAfter: 3,
  lowImpactBelow: riskyFrom,
  maxReviews: 8,
} as const;

const reviewLimitsOf = (state: PuniPlanRunState) => ({
  ...planReviewLimits,
  ...valuesOf(state).review,
});

/** The review the owner is at, or is to be at next, is the last one the settings allow. */
export const isLastReview = (state: PuniPlanRunState): boolean =>
  state.reviews.length + 1 >= reviewLimitsOf(state).maxReviews;

/** The number of the round that holds the review after which low-impact points are dropped; none before it. */
function lowImpactRound(state: PuniPlanRunState): number | undefined {
  const { lowImpactPointsAfter } = reviewLimitsOf(state);
  const reviewRounds = state.rounds.flatMap(({ node }, index) =>
    node === 'review' ? [index + 1] : [],
  );
  return reviewRounds[lowImpactPointsAfter - 1];
}

/** Splits off untraced new points past the low-impact limit with impact under `lowImpactBelow`. */
export function droppedPoints(
  scored: readonly PuniWorkflowPoint[],
  state: PuniPlanRunState,
): { readonly kept: readonly PuniWorkflowPoint[]; readonly dropped: readonly PuniWorkflowPoint[] } {
  const after = lowImpactRound(state);
  const { lowImpactBelow } = reviewLimitsOf(state);
  const traced = new Set(
    (state.proposal?.workItems ?? []).flatMap(({ traces }) =>
      traces.flatMap(({ kind, id }) => (kind === 'point' && id !== undefined ? [id] : [])),
    ),
  );
  for (const point of state.points) {
    for (const { to } of relationsOf(point)) traced.add(to);
  }
  const isDropped = (point: PuniWorkflowPoint) => {
    const { id, addedIn, impact, resolution } = point;
    return (
      after !== undefined &&
      addedIn !== undefined &&
      Number(addedIn.slice(1)) > after &&
      resolution === undefined &&
      impact !== undefined &&
      impact < lowImpactBelow &&
      !traced.has(id) &&
      !requiresOwnerDecision(point, state) &&
      policyOf(state)?.owner.decidePointsWhenAbsent !== false &&
      policyOf(state)?.points.settle !== 'owner'
    );
  };
  return {
    kept: scored.filter((point) => !isDropped(point)),
    dropped: scored.filter(isDropped),
  };
}

/** Only incidental choices in unversioned runs can be deferred at the cap. Required evidence stays attached. */
function deferredAtLimit(
  points: readonly PuniWorkflowPoint[],
  draft: string,
  maxReviews: number,
  round: string,
  state: PuniPlanRunState,
): readonly PuniWorkflowPoint[] {
  const open = new Set(openPoints(points, draft).map(({ id }) => id));
  const limit = `the hard limit of ${String(maxReviews)} reviews was reached`;
  return points.map((point) =>
    open.has(point.id) &&
    point.resolution?.effect !== 'change' &&
    !requiresOwnerDecision(point, state) &&
    policyOf(state) === undefined
      ? {
          ...point,
          resolution: {
            outcome: 'deferred',
            effect: 'none',
            reason:
              point.resolution === undefined
                ? `${limit}; deferred to the owner undecided`
                : `${limit}; deferred to the owner with its change (${point.resolution.reason}) not verified in the draft`,
            by: 'rule',
            round,
          },
        }
      : point,
  );
}

/** The final review keeps required decisions and checks on the draft being reviewed. */
export function reviewedPoints(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  if (!isLastReview(state)) return state.points;
  const round = `S${String(state.rounds.length + 1)}`;
  const draft = planRunDraftDigest(state);
  return withStatuses(
    deferredAtLimit(state.points, draft, reviewLimitsOf(state).maxReviews, round, state),
    draft,
  );
}

interface DispatchJournal {
  readonly journal: {
    tries(
      run: string,
      key: string,
    ): Promise<readonly { readonly entry: unknown; readonly finished: boolean }[]>;
  };
  now(): string;
}

function hasDispatchJournal(value: unknown): value is DispatchJournal {
  return (
    isRecord(value) &&
    isRecord(value['journal']) &&
    typeof value['journal']['tries'] === 'function' &&
    typeof value['now'] === 'function'
  );
}

/** The engine journals each dispatch under the LangGraph execution key before handing it out.
 * Adopting an unfinished attempt or replaying its receipt keeps that charge. A finished failure
 * starts another try under the same key. Schema and judge refusals start a new graph execution.
 */
async function dispatchAttempt(config: LangGraphRunnableConfig, state: PuniPlanRunState) {
  const context: unknown = config.configurable?.[dispatchContextKey];
  const key = config.executionInfo?.taskId;
  if (!hasDispatchJournal(context) || key === undefined)
    return refusePlan('the agent dispatch needs its run journal and execution key');
  const tries = await context.journal.tries(requireKept(state.run, 'run').id, key);
  const last = tries.at(-1);
  const outcome = isRecord(last?.entry) ? last.entry['outcome'] : undefined;
  const startsNewAttempt =
    last === undefined ||
    (last.finished &&
      isRecord(outcome) &&
      ['failed', 'timedOut', 'blocked'].includes(String(outcome['kind'])));
  return { tries: tries.length, startsNewAttempt, at: context.now() };
}

export function withAttemptBudget([id, dispatch, options]: PuniPlanRunTask): PuniPlanRunTask {
  const metadata = options.metadata.puni;
  if (metadata.kind !== 'agent' || metadata.performer !== 'agent') return [id, dispatch, options];
  return [
    id,
    async (state, config) => {
      const attempt = await dispatchAttempt(config, state);
      const spent = (state.agentAttempts ?? 0) + attempt.tries;
      const budget = policyOf(state)?.agentBudget;
      const hours =
        (Date.parse(attempt.at) - Date.parse(requireKept(state.run, 'run').startedAt)) / 3_600_000;
      const isAuthorized = state.authorizedTask === id && attempt.tries === 0;
      const reason =
        typeof budget?.askOwnerAfterCalls === 'number' && spent >= budget.askOwnerAfterCalls
          ? 'call limit'
          : typeof budget?.askOwnerAfterHours === 'number' && hours >= budget.askOwnerAfterHours
            ? 'elapsed time limit'
            : undefined;
      const cap = discoveryLimit(state);
      const previous = state.discoveryAttempts ?? 0;
      const discoveries = (tries: number) =>
        previous + (id === 'verify' ? Math.min(tries, Math.max(0, cap - previous)) : 0);
      if (attempt.startsNewAttempt && !isAuthorized && reason !== undefined) {
        return new Command({
          goto: id === 'stress' && sizeNow(state) !== 'risky' ? 'route' : 'budget',
          update: {
            stops: [`${id}: ${reason}`],
            budgetStop: { task: id, reason },
            reachedAt: attempt.at,
            agentAttempts: spent,
            discoveryAttempts: discoveries(attempt.tries),
          },
        });
      }
      const ordinal = attempt.tries + Number(attempt.startsNewAttempt);
      const discovers = id === 'verify' && previous + ordinal <= cap;
      const command = await dispatch(
        { ...state, discovers },
        attempt.startsNewAttempt ? planDispatchConfig(state, id, config) : config,
      );
      if (
        !(command instanceof Command) ||
        command.goto === undefined ||
        Array.isArray(command.update)
      )
        return refusePlan(`agent task ${id} returned without a route and state update`);
      return new Command({
        goto: command.goto,
        update: {
          ...command.update,
          authorizedTask: undefined,
          agentAttempts: (state.agentAttempts ?? 0) + ordinal,
          discoveryAttempts: discoveries(ordinal),
          ...(id === 'verify' && !discovers ? { stops: ['verify: discovery round limit'] } : {}),
        },
      });
    },
    { ...options, ends: [...new Set([...(options.ends ?? []), 'budget', 'route'])] },
  ];
}

const budgetReply = type({ '+': 'reject', authorize: "'one-attempt'" });

export function budgetTask(puni: PuniPlanSdk, targets: string[]): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof budgetReply>('budget', {
    performer: 'person',
    visits: 1000,
    instructions:
      'Planning stopped at the shared budget. Authorize one more attempt of this task to continue, or cancel the incomplete run.',
    input: (state) => ({
      stop: state.budgetStop,
      agentAttempts: state.agentAttempts,
      draft: state.proposal,
      points: state.points,
      draftDigest: planRunDraftDigest(state),
      incomplete: !state.proposal?.workItems.length,
      missingProof: changesToMake(state.points, planRunDraftDigest(state)).map(({ id }) => id),
    }),
    reply: {
      schema: budgetReply,
      judge: judgeAtRunPin(puni, 'budget', (_, state, turn) =>
        turn.env.actor.kind !== 'person'
          ? refusedReply('owner', 'only the owner may authorize another attempt')
          : acceptReply({ authorizedTask: requireKept(state.budgetStop, 'budget stop').task }),
      ),
    },
    then: { targets, route: (update) => requireKept(update.authorizedTask, 'authorized task') },
  });
}

/** A valid anchored proof can be restamped for this draft. A changed decision needs fresh evidence even on the same draft. */
export function checkedPlanPoints(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  if (policyOf(state) === undefined) return state.points;
  const draft = planRunDraftDigest(state);
  return state.points.map((point) => {
    if (point.verification === undefined) return point;
    if (state.proofs?.[point.id]?.identity !== proofIdentity(state, point))
      return { ...point, verification: undefined };
    if (!point.verification.holds || point.verification.draft === draft) return point;
    return { ...point, verification: { ...point.verification, draft } };
  });
}

function verifyContext(state: PuniPlanRunState) {
  if (!policyOf(state)) return undefined;
  return digestOfDraft([
    state.discovers,
    changesToMake(state.points, planRunDraftDigest(state)).map((point) =>
      proofIdentity(state, point),
    ),
  ]);
}

const planVerifyReply = verifyReplySchema.merge({
  '+': 'reject',
  'anchors?': type({ '+': 'reject', point: 'string > 0', at: 'string > 0' }).array(),
});

export function checkSteps(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof findReplySchema>('stress', {
      ...performPoints.find,
      input: (state) => findInput(subjectOf(state), state.stressCriteria ?? [], []),
      reply: {
        schema: findReplySchema,
        judge: judgeAtRunPin(puni, 'stress', (reply, state, { made }) => {
          const found = takeFound(reply, [], state.stressCriteria ?? []);
          if ('code' in found) return refusedReply(found.code, found.reason);
          const points = pointsWith(state.points, found.update.candidates ?? []);
          return acceptReply({
            points,
            stressed: true,
            stressedSize: sizeNow(state),
            authors: [made],
          });
        }),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof planVerifyReply>('verify', {
      ...performPoints.verify,
      instructions:
        performPoints.verify.instructions +
        ' When discoverNewFindings is false, check only the listed claims and return an empty noticed list. Confirm a proposed work-item anchor in anchors only if the entire check rests on that item and its dependencies. Otherwise omit it to require a full-draft check.',
      input: (state) => {
        const given = verifyInput(
          subjectOf(state),
          criteriaOf(state),
          state.points,
          planRunDraftDigest(state),
          verifyContext(state),
        );
        return {
          ...given,
          discoverNewFindings: state.discovers,
          proposedAnchors: state.proofAnchors ?? {},
          known: [...given.known, ...state.dropped],
        };
      },
      reply: {
        schema: planVerifyReply,
        judge: judgeAtRunPin(puni, 'verify', (reply, state) => {
          const gone = new Set(state.dropped.map((title) => title.trim().toLowerCase()));
          const noticed =
            state.discovers === false
              ? []
              : reply.noticed.filter(({ title }) => !gone.has(title.trim().toLowerCase()));
          const checked = takeChecks(
            { ...reply, noticed },
            state.points,
            planRunDraftDigest(state),
            criteriaOf(state),
            verifyContext(state),
          );
          if ('code' in checked) return refusedReply(checked.code, checked.reason);
          const checkedIds = new Set(reply.checks.map(({ point }) => point));
          const proofAnchors = Object.fromEntries(
            Object.entries(state.proofAnchors ?? {}).filter(([id]) => !checkedIds.has(id)),
          );
          for (const anchor of reply.anchors ?? []) {
            if (
              state.proofAnchors?.[anchor.point] !== anchor.at ||
              !reply.checks.some((check) => check.point === anchor.point && check.holds)
            )
              return refusedReply(
                'anchor',
                'confirm only a proposed anchor for a claim that holds',
              );
            proofAnchors[anchor.point] = anchor.at;
          }
          const known = new Set(state.points.map(({ id }) => id));
          const found = checked.update.points?.filter(({ id }) => !known.has(id)) ?? [];
          return acceptReply({
            ...checked.update,
            proofAnchors,
            verifierFindings: [...(state.verifierFindings ?? []), ...found.map(({ id }) => id)],
            ...(policyOf(state) === undefined
              ? {}
              : {
                  proofs: {
                    ...state.proofs,
                    ...Object.fromEntries(
                      changesToMake(state.points, planRunDraftDigest(state)).map((point) => [
                        point.id,
                        verificationOf({ ...state, proofAnchors }, point),
                      ]),
                    ),
                  },
                }),
          });
        }),
      },
      then: 'route',
    }),
  ];
}

export function reviewChoices(
  state: PuniPlanRunState,
): readonly ('accept' | 'revise' | 'abandon')[] {
  const open = openPoints(state.points, planRunDraftDigest(state));
  if (isLastReview(state)) return open.length === 0 ? ['accept', 'abandon'] : ['revise', 'abandon'];
  return open.length === 0 ? ['accept', 'revise', 'abandon'] : ['revise', 'abandon'];
}

/** The state as its review shows it, with the points of {@link reviewedPoints}. */
export const shownAtReview = (state: PuniPlanRunState): PuniPlanRunState => ({
  ...state,
  points: reviewedPoints(state),
});

export function limitsInput(state: PuniPlanRunState) {
  const { lowImpactPointsAfter, lowImpactBelow, maxReviews } = reviewLimitsOf(state);
  return {
    review: state.reviews.length + 1,
    maxReviews,
    lastReview: isLastReview(state),
    lowImpactPointsAfter,
    lowImpactBelow,
    droppedLowImpact: state.dropped.length,
  };
}
