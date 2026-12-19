import { END, START, StateGraph } from '@langchain/langgraph';
import { digestOfDraft, waivedAcceptanceOf } from '@puni-monorepo/shared-drafting';
import { riskReasonOf } from '@puni-monorepo/shared-plan';
import * as pointRules from '@puni-monorepo/shared-points';
import * as records from '@puni-monorepo/shared-records';
import {
  createAgentTask,
  createTask,
  type PuniGraphWorkflow,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { createClosingTasks, requireKept } from './closing';
import draftStep from './plan-draft.md' with { type: 'text' };
import exploreStep from './plan-explore.md' with { type: 'text' };
import { createOwnerTasks, createReviewTask } from './plan-owner';
import * as planning from './plan-run';
import type { PuniPlanRunState, PuniPlanRunTask, PuniPlanRunUpdate } from './plan-run';
import * as limits from './plan-limits';
import * as intake from './plan-context';
import { unraisedIdeasNote } from './plan-ideas';
import * as sizing from './plan-size';
import { createFollowTask } from './plan-together';
import { togetherStage } from './together-state';
import { performPoints } from './point-tasks';
import { refusedReply } from './reply-round';
import { stepText } from './step-text';
import { refusePlan } from './failures';

/** The planning host includes the current-plan export used to verify a recovered adoption. */
export type { PuniAdoptionSdk as PuniPlanSdk } from './plan-context';
const exploreReply = type({
  '+': 'reject',
  facts: type('string > 0').array(),
  points: pointRules.relatedCandidate.array(),
});
const draftReply = type({
  '+': 'reject',
  draft: records.planForm2DraftReplySchema.partial('mayMerge'),
  'choices?': pointRules.pointCandidateSchema.array(),
  'applied?': type({ '+': 'reject', point: 'string > 0', at: 'string > 0' }).array(),
  'cannot?': type({ '+': 'reject', point: 'string > 0', why: 'string > 0' }).array(),
});
const planCriteriaIds = planning.idsOf(pointRules.planCriteria);

function pointSteps(puni: planning.PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof exploreReply>('explore', {
      profileHint: 'propose',
      instructions: stepText(exploreStep, ['readOnly', 'filePaths', 'privateReply']),
      input: (state) => ({
        goal: state.puniInputs['goal'],
        criteria: pointRules.planCriteria,
        firstId: pointRules.nextPointId(state.points),
        ...(state.carries === undefined ? {} : { idea: state.carries.path }),
        ...(state.dueIdeas?.length && { dueIdeas: state.dueIdeas }),
        ...(state.chosenSize === undefined ? {} : { size: state.chosenSize }),
      }),
      reply: {
        schema: exploreReply,
        judge: planning.judgeAtRunPin(puni, 'explore', ({ facts, points }, state, { made }) => {
          const judged = pointRules.judgeCandidates(points, planCriteriaIds);
          if (judged.problem !== undefined) return refusedReply('candidates', judged.problem);
          const added = pointRules.pointsWith(state.points, points);
          const unrelated = pointRules.relationProblems(added);
          if (unrelated.length > 0) return refusedReply('relations', unrelated.join('; '));
          const note = unraisedIdeasNote(state.dueIdeas ?? [], added);
          return planning.acceptReply({
            facts,
            points: added,
            authors: [made],
            ...(note === undefined ? {} : { ideasDue: note }),
          });
        }),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof pointRules.scoreReplySchema>(
      'score',
      {
        ...performPoints.score,
        input: (state) => ({
          subject: sizing.subjectOf(state),
          criteria: planning.criteriaOf(state),
          points: sizing.pointsToScore(state),
        }),
        reply: {
          schema: pointRules.scoreReplySchema,
          judge: planning.judgeAtRunPin(puni, 'score', ({ scores }, state, { made }) => {
            const scorer = pointRules.scorerProblem(state.authors, made);
            if (scorer !== undefined) return refusedReply('scorer', scorer);
            const scored = pointRules.scoredPoints(sizing.pointsToScore(state), scores);
            if (scored.problem !== undefined) return refusedReply('scores', scored.problem);
            const { kept, dropped } = limits.droppedPoints(scored.value, state);
            const byId = new Map(kept.map((point) => [point.id, point]));
            const gone = new Set(dropped.map(({ id }) => id));
            const identities =
              sizing.policyOf(state) === undefined ? undefined : sizing.scoreIdentitiesOf(state);
            const points = state.points.filter(({ id }) => !gone.has(id));
            const fresh = points.map((prior) => {
              const point = byId.get(prior.id);
              if (!point || !identities) return point ?? prior;
              return pointRules.pointAfterRescoring(point, prior, {
                previous: state.scoreIdentities?.[point.id],
                current: identities[point.id],
              });
            });
            return planning.acceptReply({
              ...(identities !== undefined &&
              sizing.sizeNow({ ...state, points: fresh }) === 'risky'
                ? { chosenSize: 'risky' }
                : {}),
              scoreIdentities: identities,
              points: sizing.settledPlanPoints(fresh, state),
              dropped: dropped.map(({ title }) => title),
            });
          }),
        },
        then: 'route',
      },
    ),
  ];
}

function shapeProblem(state: PuniPlanRunState, { design, workItems }: records.PuniPlanForm2Draft) {
  const size = sizing.sizeNow(state);
  const isDesignOnlyNow = sizing.isDesignOnly(state);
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
  return sizing.planSizes[size].draftsFullDesign && isThin
    ? refusedReply('design', `a ${size} plan needs a design with a requirement and a component`)
    : undefined;
}

/** Reassesses the pinned target and concrete delivery bounds before carrying authority to a revision. */
function needsNewMergeDecision(
  state: PuniPlanRunState,
  draft: records.PuniPlanForm2Draft,
): boolean {
  const { proposal: previous, mergeDecision } = state;
  const owner = state.settings?.strictnessSettings?.owner;
  if (owner?.mergeReservation || mergeDecision?.by === 'person') return false;
  if (!owner?.sourceMergeGrant && mergeDecision?.by !== 'puni') return false;
  if (!previous) {
    return (
      mergeDecision?.by === 'puni' &&
      (draft.workItems.length > 0 || draft.goal !== state.puniInputs['goal'])
    );
  }
  // Both drafts use the repository and branch pinned at intake. The resolver checks that target.
  const scopeDigest = (plan: records.PuniPlanForm2Draft) => {
    const paths = records
      .leavesOf(plan.workItems)
      .flatMap(({ delivery, touches }) =>
        (touches.length ? touches : ['']).map((path) => JSON.stringify([delivery, path])),
      );
    return digestOfDraft([plan.goal, plan.scope, [...new Set(paths)].sort()]);
  };
  return scopeDigest(previous) !== scopeDigest(draft);
}

const pendingChanges = (state: PuniPlanRunState) =>
  pointRules.changesToMake(state.points, planning.planRunDraftDigest(state));

function draftStepOf(puni: planning.PuniPlanSdk): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof draftReply>('draft', {
    profileHint: 'propose',
    instructions: stepText(
      draftStep +
        '\nPreserve the supplied goal verbatim. For an applied change confined to one work item, give its location as workItem:<number>. Omit mayMerge. The workflow derives it from mergeAuthority and the concrete delivery bounds.',
      ['readOnly', 'privateReply'],
    ),
    input: (state) => ({
      goal: state.puniInputs['goal'],
      facts: state.facts ?? [],
      size: sizing.sizeNow(state),
      designOnly: sizing.isDesignOnly(state),
      leaf: sizing.valuesOf(state).leaf,
      points: pointRules.rankedPoints(state.points),
      replaces: state.replaces ?? [],
      ...(state.proposal === undefined ? {} : { draft: state.proposal }),
      ...(state.feedback === undefined ? {} : { feedback: state.feedback }),
      mergeAuthority: sizing.planningMergeAuthority(state),
      changes: pendingChanges(state),
    }),
    reply: {
      schema: draftReply,
      judge: planning.judgeAtRunPin(puni, 'draft', async (reply, state, { env, made }) => {
        if (state.puniInputs['adopt-digest'])
          return refusePlan('adoption requires the accepted work to stay unchanged');
        const { choices = [] } = reply;
        const taken = records.draftOfReply({ ...reply.draft, mayMerge: false });
        if ('problem' in taken) return refusedReply('draft', taken.problem);
        if (
          !state.proposal &&
          state.settings?.strictnessSettings?.owner.sourceMergeGrant &&
          taken.draft.goal !== state.puniInputs['goal']
        )
          return refusedReply('goal', 'preserve the supplied goal verbatim in the first draft');
        const needsMergeDecision = needsNewMergeDecision(state, taken.draft);
        const draft = {
          ...taken.draft,
          mayMerge:
            !needsMergeDecision && sizing.planningMergeAuthority(state, taken.draft).by === 'puni',
        };
        const shape = shapeProblem(state, draft);
        if (shape !== undefined) return shape;
        const judged = pointRules.judgeCandidates(choices, planCriteriaIds);
        if (judged.problem !== undefined) return refusedReply('choices', judged.problem);
        const claimed = pointRules.takeClaims(reply, state, planning.planRunDraftDigest(state));
        if ('code' in claimed) return refusedReply(claimed.code, claimed.reason);
        const points = pointRules.pointsWith(claimed.update.points ?? state.points, choices);
        if (draft.workItems.length > 0) {
          const { output } = await puni.navigator.plan.judge({
            input: {
              plan: draft,
              points,
              maxDays: sizing.valuesOf(state).leaf.maxDays,
              replaces: state.replaces ?? [],
            },
            env,
          });
          const problems = output.problems.filter(({ code }) => !planning.pointCodes.has(code));
          if (problems.length > 0) return planning.refusedProblems(problems);
        }
        const proofAnchors = {
          ...state.proofAnchors,
          ...Object.fromEntries((reply.applied ?? []).map(({ point, at }) => [point, at])),
        };
        const proposed = { ...state, points, proposal: draft, proofAnchors };
        return planning.acceptReply({
          ...claimed.update,
          ...(needsMergeDecision
            ? { needsMergeDecision, mergeDecision: undefined, merges: undefined }
            : {}),
          proofAnchors,
          points: limits.checkedPlanPoints(proposed),
          proposal: draft,
          feedback: undefined,
          authors: [made],
        });
      }),
    },
    then: {
      targets: ['verify', 'route'],
      route: (update, state) =>
        pendingChanges({ ...state, ...update }).length ? 'verify' : 'route',
    },
  });
}

// Route checks the proposal after each planning step. Adoption also checks it before verifying carried work.
function proposalCheckTask(name: 'route' | 'check-adoption') {
  return createTask<PuniPlanRunState, PuniPlanRunUpdate>(name, {
    visits: 1000,
    run: (state) => {
      const proposal = state.proposal;
      if (state.puniInputs['adopt-digest'] && state.mergeDecision?.by === 'person')
        refusePlan('the owner retained the predecessor reservation');
      const mayMerge = sizing.planningMergeAuthority(state).by === 'puni';
      const update =
        proposal && proposal.mayMerge !== mayMerge ? { proposal: { ...proposal, mayMerge } } : {};
      return Promise.resolve({
        ...update,
        points:
          state.puniInputs['adopt-digest'] && state.needsMergeDecision
            ? state.points
            : limits.checkedPlanPoints({ ...state, ...update }),
      });
    },
  });
}

const delegateTask = createTask<PuniPlanRunState, PuniPlanRunUpdate>('delegate', {
  run: (state) =>
    Promise.resolve({
      points: pointRules.withStatuses(
        pointRules.delegatedPoints(state.points),
        planning.planRunDraftDigest(state),
      ),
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
      sizing.policyOf(state)?.owner.finalAcceptance === 'conditional-waiver'
        ? { ...settings, values: { ...settings.values, acceptance: 'waived' } }
        : settings,
      irreversible,
    );
    if (acceptance === undefined) refusePlan('the settings of the run waive nothing');
    const document = planning.documentOf(state, at, { outcome: 'accepted', acceptance }, []);
    return Promise.resolve({ filing: planning.filingOf(state, document, at) });
  },
});

type PlanState = typeof intake.adoptionState.State;

function nextPlanStage(state: PlanState) {
  if (!state.adoption) return sizing.nextStage(state);
  if (state.needsMergeDecision) return 'owner-has-points';
  if (!state.approval && sizing.policyOf(state)?.owner.requireInterviewApproval) {
    const settings = requireKept(state.settings, 'settings');
    const interview = togetherStage({
      ...state,
      proposal: undefined,
      settings: { ...settings, values: sizing.valuesOf(state) },
    });
    if (interview) return interview;
  }
  const next = sizing.nextStage(state);
  if (['changes-to-make', 'owner-accepts', 'waived'].includes(next)) {
    if (pendingChanges(state).length)
      return refusePlan('the successor lacks passing proof for its accepted work');
    if (next === 'changes-to-make') return 'owner-accepts';
  }
  return next;
}

function checkAdoptionCandidate(state: PlanState): void {
  if (!state.adoption) return;
  const adopted = requireKept(state.filing, 'filing').document;
  if (
    adopted.outcome !== 'accepted' ||
    !adopted.plan.mayMerge ||
    intake.acceptedWorkDigest(adopted.plan, adopted.points) !== state.adoptedWorkDigest
  )
    refusePlan('the successor must retain the accepted work and decision actors');
  const candidate = requireKept(state.candidate, 'candidate');
  if (
    candidate.outcome !== 'filed' ||
    candidate.predecessors.length !== 1 ||
    candidate.predecessors[0] !== state.adoption.ref.path ||
    candidate.base !== state.settings?.commit ||
    candidate.commit === candidate.base
  )
    refusePlan('the confirmed predecessor or records revision changed before adoption');
}

/** Targeted adoption keeps the predecessor’s work and checks the records revision before publishing reciprocal links. Drafting and filing derive merge authority independently of final review. Its stress and verify steps keep `find` and the plan's point schemas, unchanged by bug proofs: a plan's points are choices of design, which no test at a commit runs. */
export const planWorkflow: PuniGraphWorkflow<intake.PuniAdoptionSdk> = {
  name: 'plan',
  description:
    'Plan work from a goal in one run: explore, score, ask the owner, draft the design and tasks, stress-test it, have the owner accept it, and file a plan of form 2.',
  revision: planning.planRunRevision,
  inputs: intake.planInputs,
  build: (puni) => {
    const end = createClosingTasks<PuniPlanRunState>(puni, {
      end: END,
      retries: (state) => sizing.valuesOf(state).publish.retries,
    });
    const [publishId, publish, publishOptions] = end.publish;
    const graph = new StateGraph(intake.adoptionState).addNode(...intake.contextTask(puni));
    const tasks = [
      intake.adoptionTask(),
      ...pointSteps(puni),
      createFollowTask(puni),
      draftStepOf(puni),
      ...limits.checkSteps(puni),
      ...createOwnerTasks(puni).map((task) => intake.releaseTaskFor(puni, task)),
      createReviewTask(puni),
      proposalCheckTask('route'),
      proposalCheckTask('check-adoption'),
      delegateTask,
      waiveTask,
    ];
    const agents = tasks.flatMap(([name, , { metadata }]) =>
      metadata.puni.kind === 'agent' && metadata.puni.performer === 'agent' ? [name] : [],
    );
    graph.addNode(...limits.budgetTask(puni, agents));
    for (const task of tasks) graph.addNode(...limits.withAttemptBudget(task));
    return graph
      .addConditionalEdges(
        'check-adoption',
        (state) => (!state.needsMergeDecision && pendingChanges(state).length ? 'verify' : 'route'),
        ['verify', 'route'],
      )
      .addNode(...end.file)
      .addNode(...end.check)
      .addNode(
        publishId,
        (state: PlanState, config) => {
          checkAdoptionCandidate(state);
          return publish(state, config);
        },
        publishOptions,
      )
      .addEdge(START, 'context')
      .addConditionalEdges(
        'context',
        (state) => (state.published ? END : state.adoption ? 'read-adoption' : 'explore'),
        [END, 'read-adoption', 'explore'],
      )
      .addConditionalEdges('route', nextPlanStage, planning.stageRoutes)
      .addEdge('delegate', 'route')
      .addEdge('waive', 'file')
      .addEdge('file', 'check')
      .addEdge('check', 'publish')
      .addConditionalEdges('publish', end.routePublished, end.publishTargets);
  },
};
