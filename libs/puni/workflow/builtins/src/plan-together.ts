import { riskyBelow, riskyFrom } from '@puni-monorepo/shared-plan';
import {
  judgeCandidates,
  needsOwner,
  nextPointId,
  planCriteria,
  pointsWith,
  type PuniWorkflowPoint,
  rankedForOwner,
  rankedPoints,
  relatedCandidate,
  relationProblems,
} from '@puni-monorepo/shared-points';
import { createAgentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import followStep from './plan-follow.md' with { type: 'text' };
import {
  acceptReply,
  idsOf,
  judgeAtRunPin,
  type PuniPlanRunState,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  type PuniPlanSdk,
  valuesOf,
} from './plan-run';
import { refusedReply } from './reply-round';
import { stepText } from './step-text';

/** The most questions a run made together shows the person in one round of its interview. */
const questionsPerRound = 4;

/**
 * The questions `ask` shows: every point that waits for the owner, blockers first; in a run made
 * together, the four weightiest of those not shown before, so one left unanswered is not asked again.
 */
export function questionsOf(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  const ranked = rankedForOwner(state.points, { impact: riskyFrom, p: riskyBelow });
  if (valuesOf(state).together !== true) return ranked;
  const shown = new Set(state.shown ?? []);
  return ranked.filter(({ id }) => !shown.has(id)).slice(0, questionsPerRound);
}

const followReply = type({
  '+': 'reject',
  points: relatedCandidate.array(),
  'merges?': { '+': 'reject', by: "'puni' | 'person'", words: 'string > 0' },
});

/** After each round of answers, and once before the first: the questions the answers open. */
export function createFollowTask(puni: PuniPlanSdk): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof followReply>('follow', {
    profileHint: 'propose',
    instructions: stepText(followStep, ['readOnly', 'filePaths', 'privateReply']),
    input: (state) => ({
      goal: state.puniInputs['goal'],
      facts: state.facts ?? [],
      criteria: planCriteria,
      firstId: nextPointId(state.points),
      round: state.asked ?? 0,
      answers: rankedPoints(state.points.filter(({ resolution }) => resolution?.by === 'owner')),
      questions: rankedPoints(state.points.filter(needsOwner)),
    }),
    reply: {
      schema: followReply,
      judge: judgeAtRunPin(puni, 'follow', ({ points, merges }, state, { made }) => {
        const judged = judgeCandidates(points, idsOf(planCriteria));
        if (judged.problem !== undefined) return refusedReply('candidates', judged.problem);
        const added = pointsWith(state.points, points);
        const unrelated = relationProblems(added);
        if (unrelated.length > 0) return refusedReply('relations', unrelated.join('; '));
        return acceptReply({
          points: added,
          followed: state.asked ?? 0,
          authors: [made],
          ...(merges === undefined ? {} : { merges }),
        });
      }),
    },
    then: 'route',
  });
}
