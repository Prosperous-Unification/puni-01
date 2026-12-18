import { Annotation, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord, type PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { acceptedForm2Digest, type PuniPlanDraftProblem } from '@puni-monorepo/shared-plan';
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
  leakIn,
  planConfidence,
  planCriteria,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  type PuniReachedPoint,
  withStatuses,
} from '@puni-monorepo/shared-points';
import {
  maskPlanNumbers,
  type PuniPlanForm2,
  type PuniPlanMergeDecision,
  type PuniPlanningProofs,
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
  isProfileName,
  type PuniGraphTask,
  puniChannels,
  type PuniGraphChannelsState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  type PuniReplyStamp,
} from '@puni-monorepo/shared-workflow';
import { closingChannels, type PuniClosingSdk, requireKept, lastValueChannel } from './closing';
import { renderPlanForm2 } from './plan-form-2-body';
import { type PuniPlanSize, valuesOf, sizeNow, policyOf } from './plan-size';
export { isDesignOnly, nextStage, sizeNow, valuesOf, unusedSettingProblem } from './plan-size';
import { refusePlan } from './failures';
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
  needsMergeDecision: lastValueChannel<boolean>(),
  mergeDecision: lastValueChannel<PuniPlanMergeDecision>(),
  agentAttempts: lastValueChannel<number>(),
  discoveryAttempts: lastValueChannel<number>(),
  discovers: lastValueChannel<boolean>(),
  budgetStop: lastValueChannel<{ readonly task: string; readonly reason: string }>(),
  authorizedTask: lastValueChannel<string>(),
  stops: appended<string>(),
  verifierFindings: lastValueChannel<readonly string[]>(),
  proofAnchors: lastValueChannel<Readonly<Record<string, string>>>(),
  proofs: lastValueChannel<PuniPlanningProofs>(),
  scoreIdentities: lastValueChannel<Readonly<Record<string, string>>>(),
  asked: lastValueChannel<number>(),
  chosenSize: lastValueChannel<PuniPlanSize>(),
  proposal: lastValueChannel<PuniPlanForm2Draft>(),
  approvedDesign: lastValueChannel<{ readonly digest: string; readonly round: string }>(),
  flagged: lastValueChannel<readonly PuniReachedPoint[]>(),
  stressed: lastValueChannel<boolean>(),
  stressedSize: lastValueChannel<PuniPlanSize>(),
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

/**
 * Revision-pinned runs finish with the graph that issued their tickets. The journal counts each
 * started agent try, including retries. A personal budget reply authorizes one pending call.
 * Verification checks every applied claim on its draft, even after discovery closes. Only a
 * positive check with an unchanged work-item anchor and decision evidence carries across drafts.
 * A review cap ends optional revisions while personal approvals and missing proof stay open.
 * An owner decision made after the last draft gets a change pass even at the automatic pass limit.
 * Its draft and verifier still spend the shared call budget.
 * Version 8 files the budget and approval evidence alongside the draft. Unversioned and
 * migration-compatible policies still file version 7 unless a personal merge decision needs
 * the new record. Without that decision the owner retains the merge.
 */
export const planRunRevision = 16;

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

export const planRunDraftDigest = ({ proposal }: Pick<PuniPlanRunState, 'proposal'>): string =>
  digestOfDraft(proposal ?? {});

export const designDigest = (proposal: PuniPlanForm2Draft): string =>
  digestOfDraft(proposal.design);

export const criteriaOf = ({
  stressCriteria = [],
}: PuniPlanRunState): readonly PuniWorkflowPointCriterion[] => [
  ...planCriteria,
  ...stressCriteria.filter(({ id }) => !idsOf(planCriteria).includes(id)),
];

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

/** The ended form-2 document kept by this run. */
export function documentOf(
  state: PuniPlanRunState,
  at: string,
  end:
    | { readonly outcome: 'accepted'; readonly acceptance: PuniStoredAcceptance }
    | { readonly outcome: 'abandoned'; readonly reason: string },
  last: readonly Stamp[],
): PuniPlanningDocument {
  const points = withStatuses(state.points, planRunDraftDigest(state));
  const rounds = [...state.rounds, ...last].map((stamp, index) => ({
    id: `S${String(index + 1)}`,
    ...stamp,
  }));
  const ended = {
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
  const plan = requireKept(state.proposal, 'draft');
  if (policyOf(state) === undefined && state.mergeDecision === undefined) {
    const legacy = { ...ended, schema: 'puni.plan/7' } as const;
    return end.outcome === 'accepted' ? { ...legacy, ...end, plan } : { ...legacy, ...end };
  }
  const evidence = {
    ...ended,
    schema: 'puni.plan/8',
    ...(state.approvedDesign ? { approvedDesign: state.approvedDesign } : {}),
    ...(state.approval === undefined ? {} : { approvedInterview: state.approval.digest }),
    ...(state.mergeDecision === undefined ? {} : { mergeDecision: state.mergeDecision }),
    ...(state.proofs === undefined ? {} : { proofs: state.proofs }),
    agentAttempts: state.agentAttempts ?? 0,
    discoveryAttempts: state.discoveryAttempts ?? 0,
    stops: state.stops,
    plan,
  } as const;
  return end.outcome === 'accepted'
    ? { ...evidence, ...end, acceptedDigest: acceptedForm2Digest(evidence) }
    : { ...evidence, ...end };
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

export const dispatchContextKey = 'puni_rounds';

/** Resolve pinned model aliases for this dispatch against the same host and run mappings as its ordinary score hint. */
export function planDispatchConfig(
  state: PuniPlanRunState,
  task: string,
  config: LangGraphRunnableConfig,
) {
  if (task !== 'score' && task !== 'verify') return config;
  const name = policyOf(state)?.agentProfiles[task];
  if (!name) return config;
  const context: unknown = config.configurable?.[dispatchContextKey];
  if (!isRecord(context) || !isRecord(context['profiles']))
    return refusePlan('planning needs its host profile registry');
  const host = context['profiles'];
  const choice = context['choice'];
  const byHint = isRecord(choice) && isRecord(choice['byHint']) ? choice['byHint'] : {};
  const hints = host['hints'];
  const profiles = host['profiles'];
  const selected =
    byHint[name] ??
    (isRecord(hints) ? hints[name] : undefined) ??
    (isRecord(profiles) && Object.hasOwn(profiles, name) ? name : undefined);
  if (!isProfileName(selected)) {
    const source = state.settings?.provenance?.['agentProfiles.' + task];
    if (source === 'preset' || source === 'override')
      return refusePlan('unknown planning profile ' + name);
    return config;
  }
  if (!isRecord(choice)) return config;
  return {
    ...config,
    configurable: {
      ...config.configurable,
      [dispatchContextKey]: {
        ...context,
        choice: { ...choice, byHint: { ...byHint, score: selected } },
      },
    },
  };
}
