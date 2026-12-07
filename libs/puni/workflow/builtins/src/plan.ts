import { END, START, StateGraph } from '@langchain/langgraph';
import { readDraftedSettings, waivedAcceptanceOf } from '@puni-monorepo/shared-drafting';
import { riskReasonOf } from '@puni-monorepo/shared-plan';
import { planSettings } from '@puni-monorepo/shared-planning';
import {
  addPoints,
  changesToMake,
  delegatePoints,
  withStatuses,
  findInput,
  findReplySchema,
  judgeCandidates,
  leakIn,
  planCriteria,
  pointCandidateSchema,
  rankPoints,
  relatedCandidate,
  relationProblems,
  scorePoints,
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
} from '@puni-monorepo/shared-records';
import { agentTask, type PuniGraphWorkflow, runTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { closingTasks, requireKept } from './closing';
import draftStep from './plan-draft.md' with { type: 'text' };
import exploreStep from './plan-explore.md' with { type: 'text' };
import { ownerTasks, reviewTask } from './plan-owner';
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
  refuseProblems,
  planRunRevision,
  settlePlanPoints,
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
import { planSizes } from './plan-size';
import { performPoints } from './point-tasks';
import { hostRoots, refuseReply } from './reply-round';
import { runLinkOf } from './run-link';
import { stepText } from './step-text';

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
/** The steps `explore` and `score`. */
function pointSteps(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  const unscored = ({ points }: PuniPlanRunState) =>
    points.filter(({ impact }) => impact === undefined);
  return [
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof exploreReply>('explore', {
      profileHint: 'propose',
      instructions: stepText(exploreStep),
      input: (state) => ({
        goal: state.puniInputs['goal'],
        criteria: planCriteria,
        firstId: `f-${String(state.points.length + 1)}`,
        ...(state.chosenSize === undefined ? {} : { size: state.chosenSize }),
      }),
      reply: {
        schema: exploreReply,
        judge: judgeAtRunPin(puni, 'explore', ({ facts, points }, state, { made }) => {
          const judged = judgeCandidates(points, idsOf(planCriteria));
          if (judged.problem !== undefined) return refuseReply('candidates', judged.problem);
          const added = addPoints(state.points, points);
          const unrelated = relationProblems(added);
          if (unrelated.length > 0) return refuseReply('relations', unrelated.join('; '));
          return acceptReply({ facts, points: added, authors: [made] });
        }),
      },
      then: 'route',
    }),
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof scoreReplySchema>('score', {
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
          if (scorer !== undefined) return refuseReply('scorer', scorer);
          const scored = scorePoints(unscored(state), scores);
          if (scored.problem !== undefined) return refuseReply('scores', scored.problem);
          const byId = new Map(scored.value.map((point) => [point.id, point]));
          const points = state.points.map((point) => byId.get(point.id) ?? point);
          return acceptReply({ points: settlePlanPoints(points, state) });
        }),
      },
      then: 'route',
    }),
  ];
}

/** Why the draft `draft` of a plan of `size` is refused before it is checked, or `undefined`. */
function shapeProblem(state: PuniPlanRunState, { design, workItems }: PuniPlanForm2Draft) {
  const size = sizeNow(state);
  if (isDesignOnly(state) && workItems.length > 0) {
    return refuseReply(
      'design-first',
      'a risky plan drafts its design alone first; its tasks follow once its owner approves it',
    );
  }
  const isThin = design.requirements.length === 0 || design.components.length === 0;
  return planSizes[size].fullDesign && isThin
    ? refuseReply('design', `a ${size} plan needs a design with a requirement and a component`)
    : undefined;
}

/** The step `draft`. */
function draftStepOf(puni: PuniPlanSdk): PuniPlanRunTask {
  return agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof draftReply>('draft', {
    profileHint: 'propose',
    instructions: stepText(draftStep),
    input: (state) => ({
      goal: state.puniInputs['goal'],
      facts: state.facts ?? [],
      size: sizeNow(state),
      designOnly: isDesignOnly(state),
      leaf: valuesOf(state).leaf,
      points: rankPoints(state.points),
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
        if ('problem' in taken) return refuseReply('draft', taken.problem);
        const { draft } = taken;
        const shape = shapeProblem(state, draft);
        if (shape !== undefined) return shape;
        const judged = judgeCandidates(choices, idsOf(planCriteria));
        if (judged.problem !== undefined) return refuseReply('choices', judged.problem);
        const claimed = takeClaims(reply, state, planRunDraftDigest(state));
        if ('code' in claimed) return refuseReply(claimed.code, claimed.reason);
        const points = addPoints(claimed.update.points ?? state.points, choices);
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
          if (problems.length > 0) return refuseProblems(problems);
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

/** The steps `stress` and `verify`. */
function checkSteps(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof findReplySchema>('stress', {
      ...performPoints.find,
      input: (state) => findInput(subjectOf(state), state.stressCriteria ?? [], []),
      reply: {
        schema: findReplySchema,
        judge: judgeAtRunPin(puni, 'stress', (reply, state, { made }) => {
          const found = takeFound(reply, [], state.stressCriteria ?? []);
          if ('code' in found) return refuseReply(found.code, found.reason);
          const points = addPoints(state.points, found.update.candidates ?? []);
          return acceptReply({ points, stressed: true, authors: [made] });
        }),
      },
      then: 'route',
    }),
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof verifyReplySchema>('verify', {
      ...performPoints.verify,
      input: (state) =>
        verifyInput(subjectOf(state), criteriaOf(state), state.points, planRunDraftDigest(state)),
      reply: {
        schema: verifyReplySchema,
        judge: judgeAtRunPin(puni, 'verify', (reply, state) => {
          const checked = takeChecks(
            reply,
            state.points,
            planRunDraftDigest(state),
            criteriaOf(state),
          );
          return 'code' in checked
            ? refuseReply(checked.code, checked.reason)
            : acceptReply(checked.update);
        }),
      },
      then: 'route',
    }),
  ];
}

/** The node `context`: pins the repositories, the commit and the settings, and loads the stress template. */
function contextTask(puni: PuniPlanSdk) {
  return runTask<PuniPlanRunState, PuniPlanRunUpdate>('context', {
    run: async ({ puniInputs }, env) => {
      const { size } = puniInputs;
      if (size !== undefined && size !== 'small' && size !== 'normal' && size !== 'risky') {
        throw new Error(`the input size is ${size}, which is not small, normal or risky`);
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
      if ('problem' in read) throw new Error(`the settings of the run: ${read.problem}`);
      const unused = unusedSettingProblem(read.settings.values);
      if (unused !== undefined) throw new Error(unused);
      const leak = leakIn({ goal: puniInputs['goal'] }, hostRoots(output.repositories, env));
      if (leak !== undefined) throw new Error(`the goal cannot be kept: ${leak.problem}`);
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

/** The node `waive`: a plan that is not risky is accepted under the committed file that waives its review. */
/**
 * The node `route`: a choice with no work of its own. Each step that has nothing more of its own
 * comes here, and the run goes on as {@link nextStage} says, under the reason it names.
 */
const routeTask = runTask<PuniPlanRunState, PuniPlanRunUpdate>('route', {
  run: () => Promise.resolve({}),
});

/**
 * The node `delegate`: where the settings delegate the owner's decisions, the run's agents decide
 * every point waiting for the owner, as `delegatePoints` says, for the owner's review to ratify.
 */
const delegateTask = runTask<PuniPlanRunState, PuniPlanRunUpdate>('delegate', {
  run: (state) =>
    Promise.resolve({
      points: withStatuses(delegatePoints(state.points), planRunDraftDigest(state)),
    }),
});

const waiveTask = runTask<PuniPlanRunState, PuniPlanRunUpdate>('waive', {
  run: (state) => {
    const at = requireKept(state.reachedAt, 'time');
    const irreversible = state.points.flatMap((point) =>
      riskReasonOf(point) === undefined ? [] : [point.id],
    );
    const acceptance = waivedAcceptanceOf(requireKept(state.settings, 'settings'), irreversible);
    if (acceptance === undefined) throw new Error('the settings of the run waive nothing');
    const document = documentOf(state, at, { outcome: 'accepted', acceptance }, []);
    return Promise.resolve({ filing: filingOf(state, document, at) });
  },
});

/**
 * `plan`: one run from a goal to a filed plan of form 2. An agent explores the goal, finding facts
 * and points with options; another agent scores them, and the rules settle what they may. The
 * owner is asked the rest, the most important first, until the plan is confident enough or its
 * size's rounds are used. An agent drafts the design and tasks; a new choice in them is a point,
 * scored and settlePlanPoints the same way. A risky plan's owner approves its design before its tasks are
 * drafted, and again whenever it changes. Unless the plan is small, one stress review through the
 * stress template adds its points. Every chosen change is made and seen in the draft. The owner
 * accepts the digest of the draft, its points, what it replaces and its size once the form-2 checks
 * pass; notes send the draft back. A committed file that waives acceptance skips the owner, but
 * never for a risky plan.
 * `closing` files, checks and publishes the record.
 */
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
    const end = closingTasks<PuniPlanRunState>(puni, {
      end: END,
      retries: (state) => valuesOf(state).publish.retries,
    });
    const graph = new StateGraph(PuniPlanRunStateAnnotation).addNode(...contextTask(puni));
    const tasks = [
      ...pointSteps(puni),
      draftStepOf(puni),
      ...checkSteps(puni),
      ...ownerTasks(puni),
      reviewTask(puni),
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
