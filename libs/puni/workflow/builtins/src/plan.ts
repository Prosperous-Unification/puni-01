import { END, START, StateGraph } from '@langchain/langgraph';
import { readDraftedSettings, waivedAcceptanceOf } from '@puni-monorepo/shared-drafting';
import { riskReasonOf } from '@puni-monorepo/shared-plan';
import { planSettings } from '@puni-monorepo/shared-planning';
import {
  pointsWith,
  changesToMake,
  delegatedPoints,
  withStatuses,
  findInput,
  findReplySchema,
  judgeCandidates,
  leakIn,
  nextPointId,
  planCriteria,
  pointCandidateSchema,
  rankedPoints,
  relatedCandidate,
  relationProblems,
  scoredPoints,
  scoreReplySchema,
  scorerProblem,
  takeChecks,
  takeClaims,
  takeFound,
  verifyInput,
  verifyReplySchema,
} from '@puni-monorepo/shared-points';
import {
  type PuniPlanForm2Draft,
  draftOfReply,
  planForm2DraftReplySchema,
  stressTemplateId,
  runLinkOf,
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
  settledPlanPoints,
  stageRoutes,
  type PuniPlanRunState,
  sizeNow,
  replacedPlans,
  judgeAtRunPin,
  subjectOf,
  type PuniPlanRunTask,
  unusedSettingProblem,
  type PuniPlanRunUpdate,
  valuesOf,
} from './plan-run';
import { droppedPoints } from './plan-limits';
import { planSizes } from './plan-size';
import { performPoints } from './point-tasks';
import { hostRoots, refusedReply } from './reply-round';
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
  const unscored = ({ points }: PuniPlanRunState) =>
    points.filter(({ impact }) => impact === undefined);
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof exploreReply>('explore', {
      profileHint: 'propose',
      instructions: stepText(exploreStep, ['readOnly', 'filePaths', 'privateReply']),
      input: (state) => ({
        goal: state.puniInputs['goal'],
        criteria: planCriteria,
        firstId: nextPointId(state.points),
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
          return acceptReply({ facts, points: added, authors: [made] });
        }),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof scoreReplySchema>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subjectOf(state),
        criteria: criteriaOf(state),
        points: unscored(state),
      }),
      reply: {
        schema: scoreReplySchema,
        judge: judgeAtRunPin(puni, 'score', ({ scores }, state, { made }) => {
          const scorer = scorerProblem(state.authors, made);
          if (scorer !== undefined) return refusedReply('scorer', scorer);
          const scored = scoredPoints(unscored(state), scores);
          if (scored.problem !== undefined) return refusedReply('scores', scored.problem);
          const { kept, dropped } = droppedPoints(scored.value, state);
          const byId = new Map(kept.map((point) => [point.id, point]));
          const gone = new Set(dropped.map(({ id }) => id));
          const points = state.points.flatMap((point) =>
            gone.has(point.id) ? [] : [byId.get(point.id) ?? point],
          );
          return acceptReply({
            points: settledPlanPoints(points, state),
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
    instructions: stepText(draftStep, ['readOnly', 'privateReply']),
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
      changes: changesToMake(state.points, planRunDraftDigest(state)),
    }),
    reply: {
      schema: draftReply,
      judge: judgeAtRunPin(puni, 'draft', async (reply, state, { env, made }) => {
        const { choices = [] } = reply;
        const taken = draftOfReply(reply.draft);
        if ('problem' in taken) return refusedReply('draft', taken.problem);
        const { draft } = taken;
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
        return acceptReply({
          ...claimed.update,
          points,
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

function checkSteps(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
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
          return acceptReply({ points, stressed: true, authors: [made] });
        }),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof verifyReplySchema>('verify', {
      ...performPoints.verify,
      input: (state) => {
        const given = verifyInput(
          subjectOf(state),
          criteriaOf(state),
          state.points,
          planRunDraftDigest(state),
        );
        return { ...given, known: [...given.known, ...state.dropped] };
      },
      reply: {
        schema: verifyReplySchema,
        judge: judgeAtRunPin(puni, 'verify', (reply, state) => {
          const gone = new Set(state.dropped.map((title) => title.trim().toLowerCase()));
          const noticed = reply.noticed.filter(
            ({ title }) => !gone.has(title.trim().toLowerCase()),
          );
          const checked = takeChecks(
            { ...reply, noticed },
            state.points,
            planRunDraftDigest(state),
            criteriaOf(state),
          );
          return 'code' in checked
            ? refusedReply(checked.code, checked.reason)
            : acceptReply(checked.update);
        }),
      },
      then: 'route',
    }),
  ];
}

function contextTask(puni: PuniPlanSdk) {
  return createTask<PuniPlanRunState, PuniPlanRunUpdate>('context', {
    run: async ({ puniInputs }, env) => {
      const { size } = puniInputs;
      if (size !== undefined && size !== 'small' && size !== 'normal' && size !== 'risky') {
        refuseInput(`the input size is ${size}, which is not small, normal or risky`);
      }
      const run = runLinkOf(env);
      const runId = run.id;
      const { output, meta } = await puni.navigator.planning.pin.plan({
        input: {
          settings: puniInputs['settings-preset'],
          set: puniInputs['settings-override'],
        },
        env,
      });
      const read = readDraftedSettings(planSettings, output.settings);
      if ('problem' in read) refusePlan(`the settings of the run: ${read.problem}`);
      const unused = unusedSettingProblem(read.settings.values);
      if (unused !== undefined) refusePlan(unused);
      const leak = leakIn({ goal: puniInputs['goal'] }, hostRoots(output.repositories, env));
      if (leak !== undefined) refusePlan(`the goal cannot be kept: ${leak.problem}`);
      const found = puni.checkoutRegistry.locate(env.workspace.root);
      const { root } = puni.checkoutRegistry.resolve(found, 'system-state');
      const { criteria } = puni.reviewTemplates.load(root, stressTemplateId);
      const supersedes = puniInputs['supersedes'] ?? '';
      const replaces = await replacedPlans(puni, supersedes, output.repositories, runId, env);
      return {
        replaces,
        repositories: output.repositories,
        commit: output.commit,
        settings: output.settings,
        run,
        stressCriteria: criteria,
        ...(size === undefined ? {} : { chosenSize: size }),
        reachedAt: meta.finishedAt,
      };
    },
  });
}

const routeTask = createTask<PuniPlanRunState, PuniPlanRunUpdate>('route', {
  // Every stage of the plan returns here; its review limits end the run long before this.
  visits: 1000,
  run: () => Promise.resolve({}),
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
    const acceptance = waivedAcceptanceOf(requireKept(state.settings, 'settings'), irreversible);
    if (acceptance === undefined) refusePlan('the settings of the run waive nothing');
    const document = documentOf(state, at, { outcome: 'accepted', acceptance }, []);
    return Promise.resolve({ filing: filingOf(state, document, at) });
  },
});

export const planWorkflow: PuniGraphWorkflow<PuniPlanSdk> = {
  name: 'plan',
  description:
    'Plan work from a goal in one run: explore, score, ask the owner, draft the design and tasks, stress-test it, have the owner accept it, and file a plan of form 2.',
  revision: planRunRevision,
  inputs: {
    goal: { description: 'What the plan is for, with the artifacts it names.' },
    supersedes: {
      description: 'The comma-separated paths of the current plans this one replaces.',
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
    const graph = new StateGraph(PuniPlanRunStateAnnotation).addNode(...contextTask(puni));
    const tasks = [
      ...pointSteps(puni),
      draftStepOf(puni),
      ...checkSteps(puni),
      ...createOwnerTasks(puni),
      createReviewTask(puni),
      routeTask,
      delegateTask,
      waiveTask,
    ];
    for (const task of tasks) graph.addNode(...task);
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
