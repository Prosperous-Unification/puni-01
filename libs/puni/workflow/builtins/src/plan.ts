import { END, START, StateGraph } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { waivedAcceptanceOf } from '@puni-monorepo/shared-drafting';
import { riskReasonOf } from '@puni-monorepo/shared-plan';
import {
  pointsWith,
  pointAfterRescoring,
  changesToMake,
  delegatedPoints,
  withStatuses,
  judgeCandidates,
  nextPointId,
  planCriteria,
  pointCandidateSchema,
  rankedPoints,
  relatedCandidate,
  relationProblems,
  scoredPoints,
  scoreReplySchema,
  scorerProblem,
  takeClaims,
} from '@puni-monorepo/shared-points';
import {
  type PuniPlanForm2Draft,
  draftOfReply,
  planForm2DraftReplySchema,
} from '@puni-monorepo/shared-records';
import {
  createAgentTask,
  type PuniGraphWorkflow,
  createTask,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { createClosingTasks, requireKept } from './closing';
import draftStep from './plan-draft.md' with { type: 'text' };
import exploreStep from './plan-explore.md' with { type: 'text' };
import { createOwnerTasks, createReviewTask } from './plan-owner';
import {
  acceptReply,
  criteriaOf,
  documentOf,
  planRunDraftDigest,
  filingOf,
  idsOf,
  isDesignOnly,
  nextStage,
  type PuniPlanSdk,
  PuniPlanRunStateAnnotation,
  pointCodes,
  refusedProblems,
  planRunRevision,
  stageRoutes,
  type PuniPlanRunState,
  sizeNow,
  judgeAtRunPin,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  valuesOf,
} from './plan-run';
import {
  checkedPlanPoints,
  checkSteps,
  budgetTask,
  withAttemptBudget,
  droppedPoints,
} from './plan-limits';
import { contextTask } from './plan-context';
import { unraisedIdeasNote } from './plan-ideas';
import {
  needsNewMergeDecision,
  subjectOf,
  pointsToScore,
  scoreIdentitiesOf,
  policyOf,
  settledPlanPoints,
  planSizes,
} from './plan-size';
import { createFollowTask } from './plan-together';
import { performPoints } from './point-tasks';
import { refusedReply } from './reply-round';
import { stepText } from './step-text';
import { refuseInput, refusePlan } from './failures';

export type { PuniPlanSdk } from './plan-run';
const exploreReply = type({
  '+': 'reject',
  facts: type('string > 0').array(),
  points: relatedCandidate.array(),
});
const draftReply = type({
  '+': 'reject',
  draft: planForm2DraftReplySchema,
  'choices?': pointCandidateSchema.array(),
  'applied?': type({ '+': 'reject', point: 'string > 0', at: 'string > 0' }).array(),
  'cannot?': type({ '+': 'reject', point: 'string > 0', why: 'string > 0' }).array(),
});
function pointSteps(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof exploreReply>('explore', {
      profileHint: 'propose',
      instructions: stepText(exploreStep, ['readOnly', 'filePaths', 'privateReply']),
      input: (state) => ({
        goal: state.puniInputs['goal'],
        criteria: planCriteria,
        firstId: nextPointId(state.points),
        ...(state.carries === undefined ? {} : { idea: state.carries.path }),
        ...(state.dueIdeas === undefined || state.dueIdeas.length === 0
          ? {}
          : { dueIdeas: state.dueIdeas }),
        ...(state.chosenSize === undefined ? {} : { size: state.chosenSize }),
      }),
      reply: {
        schema: exploreReply,
        judge: judgeAtRunPin(puni, 'explore', ({ facts, points }, state, { made }) => {
          const judged = judgeCandidates(points, idsOf(planCriteria));
          if (judged.problem !== undefined) return refusedReply('candidates', judged.problem);
          const added = pointsWith(state.points, points);
          const unrelated = relationProblems(added);
          if (unrelated.length > 0) return refusedReply('relations', unrelated.join('; '));
          const note = unraisedIdeasNote(state.dueIdeas ?? [], added);
          return acceptReply({
            facts,
            points: added,
            authors: [made],
            ...(note === undefined ? {} : { ideasDue: note }),
          });
        }),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof scoreReplySchema>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subjectOf(state),
        criteria: criteriaOf(state),
        points: pointsToScore(state),
      }),
      reply: {
        schema: scoreReplySchema,
        judge: judgeAtRunPin(puni, 'score', ({ scores }, state, { made }) => {
          const scorer = scorerProblem(state.authors, made);
          if (scorer !== undefined) return refusedReply('scorer', scorer);
          const scored = scoredPoints(pointsToScore(state), scores);
          if (scored.problem !== undefined) return refusedReply('scores', scored.problem);
          const { kept, dropped } = droppedPoints(scored.value, state);
          const byId = new Map(kept.map((point) => [point.id, point]));
          const gone = new Set(dropped.map(({ id }) => id));
          const identities = policyOf(state) === undefined ? undefined : scoreIdentitiesOf(state);
          const points = state.points.filter(({ id }) => !gone.has(id));
          const fresh = points.map((prior) => {
            const point = byId.get(prior.id);
            if (!point || !identities) return point ?? prior;
            return pointAfterRescoring(point, prior, {
              previous: state.scoreIdentities?.[point.id],
              current: identities[point.id],
            });
          });
          return acceptReply({
            ...(identities !== undefined && sizeNow({ ...state, points: fresh }) === 'risky'
              ? { chosenSize: 'risky' }
              : {}),
            scoreIdentities: identities,
            points: settledPlanPoints(fresh, state),
            dropped: dropped.map(({ title }) => title),
          });
        }),
      },
      then: 'route',
    }),
  ];
}

function shapeProblem(state: PuniPlanRunState, { design, workItems }: PuniPlanForm2Draft) {
  const size = sizeNow(state);
  const isDesignOnlyNow = isDesignOnly(state);
  if (isDesignOnlyNow && workItems.length > 0) {
    return refusedReply(
      'design-first',
      'a risky plan drafts its design alone first; its tasks follow once its owner approves it',
    );
  }
  if (!isDesignOnlyNow && workItems.length === 0) {
    return refusedReply(
      'tasks-missing',
      "this draft must carry the plan's work items in `workItems`; a draft with none is refused",
    );
  }
  const isThin = design.requirements.length === 0 || design.components.length === 0;
  return planSizes[size].draftsFullDesign && isThin
    ? refusedReply('design', `a ${size} plan needs a design with a requirement and a component`)
    : undefined;
}

function draftStepOf(puni: PuniPlanSdk): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof draftReply>('draft', {
    profileHint: 'propose',
    instructions: stepText(
      draftStep +
        '\nFor an applied change confined to one work item, give its location as workItem:<number>. mayMerge follows the owner decision in mergeAuthority.',
      ['readOnly', 'privateReply'],
    ),
    input: (state) => ({
      goal: state.puniInputs['goal'],
      facts: state.facts ?? [],
      size: sizeNow(state),
      designOnly: isDesignOnly(state),
      leaf: valuesOf(state).leaf,
      points: rankedPoints(state.points),
      replaces: state.replaces ?? [],
      ...(state.proposal === undefined ? {} : { draft: state.proposal }),
      ...(state.feedback === undefined ? {} : { feedback: state.feedback }),
      mergeAuthority: state.mergeDecision ?? { by: 'person' },
      changes: changesToMake(state.points, planRunDraftDigest(state)),
    }),
    reply: {
      schema: draftReply,
      judge: judgeAtRunPin(puni, 'draft', async (reply, state, { env, made }) => {
        const { choices = [] } = reply;
        const taken = draftOfReply(reply.draft);
        if ('problem' in taken) return refusedReply('draft', taken.problem);
        const needsMergeDecision = needsNewMergeDecision(state, taken.draft);
        const draft = {
          ...taken.draft,
          mayMerge: !needsMergeDecision && state.mergeDecision?.by === 'puni',
        };
        const shape = shapeProblem(state, draft);
        if (shape !== undefined) return shape;
        const judged = judgeCandidates(choices, idsOf(planCriteria));
        if (judged.problem !== undefined) return refusedReply('choices', judged.problem);
        const claimed = takeClaims(reply, state, planRunDraftDigest(state));
        if ('code' in claimed) return refusedReply(claimed.code, claimed.reason);
        const points = pointsWith(claimed.update.points ?? state.points, choices);
        if (draft.workItems.length > 0) {
          const { output } = await puni.navigator.plan.judge({
            input: {
              plan: draft,
              points,
              maxDays: valuesOf(state).leaf.maxDays,
              replaces: state.replaces ?? [],
            },
            env,
          });
          const problems = output.problems.filter(({ code }) => !pointCodes.has(code));
          if (problems.length > 0) return refusedProblems(problems);
        }
        const proofAnchors = {
          ...state.proofAnchors,
          ...Object.fromEntries((reply.applied ?? []).map(({ point, at }) => [point, at])),
        };
        const checked = checkedPlanPoints({ ...state, points, proposal: draft, proofAnchors });
        return acceptReply({
          ...claimed.update,
          ...(needsMergeDecision
            ? { needsMergeDecision, mergeDecision: undefined, merges: undefined }
            : {}),
          proofAnchors,
          points: checked,
          proposal: draft,
          feedback: undefined,
          authors: [made],
        });
      }),
    },
    then: {
      targets: ['verify', 'route'],
      route: (update, state) => {
        const next = { ...state, ...update };
        return changesToMake(next.points, planRunDraftDigest(next)).length > 0 ? 'verify' : 'route';
      },
    },
  });
}

const routeTask = createTask<PuniPlanRunState, PuniPlanRunUpdate>('route', {
  // Every stage of the plan returns here; its review limits end the run long before this.
  visits: 1000,
  run: (state) => Promise.resolve({ points: checkedPlanPoints(state) }),
});

const delegateTask = createTask<PuniPlanRunState, PuniPlanRunUpdate>('delegate', {
  run: (state) =>
    Promise.resolve({
      points: withStatuses(delegatedPoints(state.points), planRunDraftDigest(state)),
    }),
});

const waiveTask = createTask<PuniPlanRunState, PuniPlanRunUpdate>('waive', {
  run: (state) => {
    const at = requireKept(state.reachedAt, 'time');
    const irreversible = state.points.flatMap((point) =>
      riskReasonOf(point) === undefined ? [] : [point.id],
    );
    const settings = requireKept(state.settings, 'settings');
    const acceptance = waivedAcceptanceOf(
      policyOf(state)?.owner.finalAcceptance === 'conditional-waiver'
        ? { ...settings, values: { ...settings.values, acceptance: 'waived' } }
        : settings,
      irreversible,
    );
    if (acceptance === undefined) refusePlan('the settings of the run waive nothing');
    const document = documentOf(state, at, { outcome: 'accepted', acceptance }, []);
    return Promise.resolve({ filing: filingOf(state, document, at) });
  },
});

/** Its stress and verify steps keep `find` and the plan's point schemas, unchanged by bug proofs: a plan's points are choices of design, which no test at a commit runs. */
export const planWorkflow: PuniGraphWorkflow<PuniPlanSdk> = {
  name: 'plan',
  description:
    'Plan work from a goal in one run: explore, score, ask the owner, draft the design and tasks, stress-test it, have the owner accept it, and file a plan of form 2.',
  revision: planRunRevision,
  inputs: {
    strictness: {
      description:
        'Planning scrutiny: light, standard or strict. Strict reserves substantive choices and final acceptance for the owner.',
      optional: true,
    },
    goal: { description: 'What the plan is for, with the artifacts it names.' },
    supersedes: {
      description: 'The comma-separated paths of the current plans this one replaces.',
      optional: true,
    },
    idea: {
      description:
        'The path of an idea in nav/ideas/020-confirmed/ this plan carries out; filing an accepted plan moves it to 040-completed.',
      optional: true,
    },
    size: {
      description:
        'small, normal or risky: the size the owner sets. Left out, puni proposes one. A plan puni finds risky stays risky.',
      optional: true,
    },
    'settings-preset': {
      description:
        'The settings to start from: a settings file of the records repository, nav/settings/plan/<name>.json, or the shipped default (when left out) or quick.',
      optional: true,
    },
    'settings-override': {
      description:
        'A JSON object of settings merged over the preset, such as {"stress":{"rounds":1}}; stress.enabled and stress.runs are refused.',
      optional: true,
    },
  },
  build: (puni) => {
    const end = createClosingTasks<PuniPlanRunState>(puni, {
      end: END,
      retries: (state) => valuesOf(state).publish.retries,
    });
    const [id, pin, options] = contextTask(puni);
    const graph = new StateGraph(PuniPlanRunStateAnnotation).addNode(
      id,
      (state: PuniPlanRunState, config) => {
        const strictness = state.puniInputs['strictness'];
        if (strictness === undefined) return pin(state, config);
        const overrides: unknown = JSON.parse(state.puniInputs['settings-override'] ?? '{}');
        if (!isRecord(overrides)) refuseInput('settings-override must be an object');
        if ('strictness' in overrides && overrides['strictness'] !== strictness)
          refuseInput('choose one strictness for the input and settings-override');
        return pin(
          {
            ...state,
            puniInputs: {
              ...state.puniInputs,
              'settings-override': JSON.stringify({ ...overrides, strictness }),
            },
          },
          config,
        );
      },
      options,
    );
    const tasks = [
      ...pointSteps(puni),
      createFollowTask(puni),
      draftStepOf(puni),
      ...checkSteps(puni),
      ...createOwnerTasks(puni),
      createReviewTask(puni),
      routeTask,
      delegateTask,
      waiveTask,
    ];
    const agents = tasks.flatMap(([name, , { metadata }]) =>
      metadata.puni.kind === 'agent' && metadata.puni.performer === 'agent' ? [name] : [],
    );
    graph.addNode(...budgetTask(puni, agents));
    for (const task of tasks) graph.addNode(...withAttemptBudget(task));
    return graph
      .addNode(...end.file)
      .addNode(...end.check)
      .addNode(...end.publish)
      .addEdge(START, 'context')
      .addEdge('context', 'explore')
      .addConditionalEdges('route', nextStage, stageRoutes)
      .addEdge('delegate', 'route')
      .addEdge('waive', 'file')
      .addEdge('file', 'check')
      .addEdge('check', 'publish')
      .addConditionalEdges('publish', end.routePublished, end.publishTargets);
  },
};
