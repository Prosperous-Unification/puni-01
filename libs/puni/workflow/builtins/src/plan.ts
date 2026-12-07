import { END, START, StateGraph } from '@langchain/langgraph';
import { readDraftedSettings, waive } from '@puni-monorepo/shared-drafting';
import { riskOf } from '@puni-monorepo/shared-plan';
import { planSettings } from '@puni-monorepo/shared-planning';
import {
  addPoints,
  changesToMake,
  delegatePoints,
  findInput,
  findReply,
  judgeCandidates,
  leakIn,
  planCriteria,
  pointCandidate,
  rankPoints,
  relatedCandidate,
  relationProblems,
  scorePoints,
  scoreReply,
  scorerProblem,
  takeChecks,
  takeClaims,
  takeFound,
  verifyInput,
  verifyReply,
} from '@puni-monorepo/shared-points';
import {
  type PlanForm2Draft,
  draftOfReply,
  planForm2DraftReply,
  stressTemplateId,
} from '@puni-monorepo/shared-records';
import { agentTask, type GraphWorkflow, runTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { closing, kept } from './closing';
import draftStep from './plan-draft.md' with { type: 'text' };
import exploreStep from './plan-explore.md' with { type: 'text' };
import { ownerSteps, reviewStep } from './plan-owner';
import {
  accept,
  criteriaOf,
  documentOf,
  draftDigest,
  filingOf,
  idsOf,
  isDesignOnly,
  nextStage,
  type PlanSdk,
  PlanState,
  pointCodes,
  refuseProblems,
  revision,
  settled,
  stageRoutes,
  type Shape,
  sizeNow,
  replacedPlans,
  stamped,
  subjectOf,
  type Task,
  unusedSettingProblem,
  type Update,
  valuesOf,
} from './plan-run';
import { sizes } from './plan-size';
import { performPoints } from './point-tasks';
import { hostRoots, refused } from './reply-round';
import { stepText } from './step-text';

export type { PlanSdk } from './plan-run';

const exploreReply = type({
  '+': 'reject',
  facts: type('string > 0').array(),
  points: relatedCandidate.array(),
});
const draftReply = type({
  '+': 'reject',
  draft: planForm2DraftReply,
  'choices?': pointCandidate.array(),
  'applied?': type({ '+': 'reject', point: 'string > 0', at: 'string > 0' }).array(),
  'cannot?': type({ '+': 'reject', point: 'string > 0', why: 'string > 0' }).array(),
});
/** The steps `explore` and `score`. */
function pointSteps(puni: PlanSdk): readonly Task[] {
  const unscored = ({ points }: Shape) => points.filter(({ impact }) => impact === undefined);
  return [
    agentTask<Shape, Update, typeof exploreReply>('explore', {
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
        judge: stamped(puni, 'explore', ({ facts, points }, state, { made }) => {
          const judged = judgeCandidates(points, idsOf(planCriteria));
          if (judged.problem !== undefined) return refused('candidates', judged.problem);
          const added = addPoints(state.points, points);
          const unrelated = relationProblems(added);
          if (unrelated.length > 0) return refused('relations', unrelated.join('; '));
          return accept({ facts, points: added, authors: [made] });
        }),
      },
      then: 'route',
    }),
    agentTask<Shape, Update, typeof scoreReply>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subjectOf(state),
        criteria: criteriaOf(state),
        points: unscored(state),
      }),
      reply: {
        schema: scoreReply,
        judge: stamped(puni, 'score', ({ scores }, state, { made }) => {
          const scorer = scorerProblem(state.authors, made);
          if (scorer !== undefined) return refused('scorer', scorer);
          const scored = scorePoints(unscored(state), scores);
          if (scored.problem !== undefined) return refused('scores', scored.problem);
          const byId = new Map(scored.value.map((point) => [point.id, point]));
          const points = state.points.map((point) => byId.get(point.id) ?? point);
          return accept({ points: settled(points, state) });
        }),
      },
      then: 'route',
    }),
  ];
}

/** Why the draft `draft` of a plan of `size` is refused before it is checked, or `undefined`. */
function shapeProblem(state: Shape, { design, workItems }: PlanForm2Draft) {
  const size = sizeNow(state);
  if (isDesignOnly(state) && workItems.length > 0) {
    return refused(
      'design-first',
      'a risky plan drafts its design alone first; its tasks follow once its owner approves it',
    );
  }
  const isThin = design.requirements.length === 0 || design.components.length === 0;
  return sizes[size].fullDesign && isThin
    ? refused('design', `a ${size} plan needs a design with a requirement and a component`)
    : undefined;
}

/** The step `draft`. */
function draftStepOf(puni: PlanSdk): Task {
  return agentTask<Shape, Update, typeof draftReply>('draft', {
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
      changes: changesToMake(state.points, draftDigest(state)),
    }),
    reply: {
      schema: draftReply,
      judge: stamped(puni, 'draft', async (reply, state, { env, made }) => {
        const { choices = [] } = reply;
        const taken = draftOfReply(reply.draft);
        if ('problem' in taken) return refused('draft', taken.problem);
        const { draft } = taken;
        const shape = shapeProblem(state, draft);
        if (shape !== undefined) return shape;
        const judged = judgeCandidates(choices, idsOf(planCriteria));
        if (judged.problem !== undefined) return refused('choices', judged.problem);
        const claimed = takeClaims(reply, state, draftDigest(state));
        if ('code' in claimed) return refused(claimed.code, claimed.reason);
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
        return accept({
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
        return changesToMake(next.points, draftDigest(next)).length > 0 ? 'verify' : 'route';
      },
    },
  });
}

/** The steps `stress` and `verify`. */
function checkSteps(puni: PlanSdk): readonly Task[] {
  return [
    agentTask<Shape, Update, typeof findReply>('stress', {
      ...performPoints.find,
      input: (state) => findInput(subjectOf(state), state.stressCriteria ?? [], []),
      reply: {
        schema: findReply,
        judge: stamped(puni, 'stress', (reply, state, { made }) => {
          const found = takeFound(reply, [], state.stressCriteria ?? []);
          if ('code' in found) return refused(found.code, found.reason);
          const points = addPoints(state.points, found.update.candidates ?? []);
          return accept({ points, stressed: true, authors: [made] });
        }),
      },
      then: 'route',
    }),
    agentTask<Shape, Update, typeof verifyReply>('verify', {
      ...performPoints.verify,
      input: (state) =>
        verifyInput(subjectOf(state), criteriaOf(state), state.points, draftDigest(state)),
      reply: {
        schema: verifyReply,
        judge: stamped(puni, 'verify', (reply, state) => {
          const checked = takeChecks(reply, state.points, draftDigest(state), criteriaOf(state));
          return 'code' in checked ? refused(checked.code, checked.reason) : accept(checked.update);
        }),
      },
      then: 'route',
    }),
  ];
}

/** The node `context`: pins the repositories, the commit and the settings, and loads the stress template. */
function contextTask(puni: PlanSdk) {
  return runTask<Shape, Update>('context', {
    run: async ({ puniInputs }, env) => {
      const { size } = puniInputs;
      if (size !== undefined && size !== 'small' && size !== 'normal' && size !== 'risky') {
        throw new Error(`the input size is ${size}, which is not small, normal or risky`);
      }
      const { runId, startedAt } = kept(env.run, 'run in its env');
      const { output, meta } = await puni.navigator.planning.pin.plan({
        input: { settings: puniInputs['settings'], set: puniInputs['set'] },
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
        run: { id: runId, startedAt },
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
const routeTask = runTask<Shape, Update>('route', { run: () => Promise.resolve({}) });

/**
 * The node `delegate`: where the settings delegate the owner's decisions, the run's agents decide
 * every point waiting for the owner, as `delegatePoints` says, for the owner's review to ratify.
 */
const delegateTask = runTask<Shape, Update>('delegate', {
  run: (state) => Promise.resolve({ points: delegatePoints(state.points) }),
});

const waiveTask = runTask<Shape, Update>('waive', {
  run: (state) => {
    const at = kept(state.reachedAt, 'time');
    const irreversible = state.points.flatMap((point) =>
      riskOf(point) === undefined ? [] : [point.id],
    );
    const acceptance = waive(kept(state.settings, 'settings'), irreversible);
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
 * scored and settled the same way. A risky plan's owner approves its design before its tasks are
 * drafted, and again whenever it changes. Unless the plan is small, one stress review through the
 * stress template adds its points. Every chosen change is made and seen in the draft. The owner
 * accepts the digest of the draft, its points, what it replaces and its size once the form-2 checks
 * pass; notes send the draft back. A committed file that waives acceptance skips the owner, but
 * never for a risky plan.
 * `closing` files, checks and publishes the record.
 */
export const plan: GraphWorkflow<PlanSdk> = {
  name: 'plan',
  description:
    'Plan work from a goal in one run: explore, score, ask the owner, draft the design and tasks, stress-test it, have the owner accept it, and file a plan of form 2.',
  revision,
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
    settings: {
      description:
        'default (when left out), quick, or a settings file of the records repository, dash/planning/plan/<name>.json.',
      optional: true,
    },
    set: {
      description:
        'A JSON object of settings merged on top, such as {"stress":{"rounds":1}}; stress.enabled and stress.runs are refused.',
      optional: true,
    },
  },
  build: (puni) => {
    const end = closing<Shape>(puni, {
      end: END,
      retries: (state) => valuesOf(state).publish.retries,
    });
    const graph = new StateGraph(PlanState).addNode(...contextTask(puni));
    const tasks = [
      ...pointSteps(puni),
      draftStepOf(puni),
      ...checkSteps(puni),
      ...ownerSteps(puni),
      reviewStep(puni),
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
