import { acceptedForm2Digest, riskOf, riskyBelow, riskyFrom } from '@puni-monorepo/shared-plan';
import {
  acceptProblem,
  needsOwner,
  ownerDecision,
  planConfidence,
  rankForOwner,
  rankPoints,
  reviewInput,
  takeDecisions,
} from '@puni-monorepo/shared-points';
import type { PuniStoredReview } from '@puni-monorepo/shared-records';
import { agentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { requireKept } from './closing';
import {
  acceptReply,
  designDigest,
  documentOf,
  draftDigest,
  judgeFiled,
  nextNodeAfterStep,
  onwardTargets,
  type PuniPlanSdk,
  refuseProblems,
  type PuniPlanRunState,
  sizeNow,
  judgeAtRunPin,
  type PuniPlanRunNode,
  type PuniPlanRunUpdate,
  valuesOf,
} from './plan-run';
import { planSizes } from './plan-size';
import { refuseReply } from './reply-round';

const askReply = type({
  '+': 'reject',
  decisions: ownerDecision.array(),
  'size?': "'small' | 'normal' | 'risky'",
});
const designReply = type({
  '+': 'reject',
  verdict: "'approve' | 'change'",
  'digest?': 'string',
  'feedback?': 'string',
});
const reviewReply = type({
  '+': 'reject',
  verdict: "'accept' | 'revise' | 'abandon'",
  digest: 'string',
  'notes?': 'string',
  'decisions?': ownerDecision.array(),
});

/** The steps `ask` and `design`, which the owner performs. */
export function ownerSteps(puni: PuniPlanSdk): readonly PuniPlanRunNode[] {
  return [
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof askReply>('ask', {
      performer: 'person',
      instructions:
        'Decide the points in needsYou, the first first: choose an option, give another answer, dismiss it or defer it, each with a reason. Decide as many as you like; the rest wait for the draft. You may set the size of the plan: small, normal or risky. A plan puni finds risky stays risky.',
      input: (state) => {
        const size = sizeNow(state);
        return {
          size,
          confidence: planConfidence(state.points),
          round: (state.asked ?? 0) + 1,
          rounds: planSizes[size].askRounds,
          needsYou: rankForOwner(state.points, { impact: riskyFrom, p: riskyBelow }),
          resolved: rankPoints(state.points.filter((point) => !needsOwner(point))),
        };
      },
      reply: {
        schema: askReply,
        judge: judgeAtRunPin(puni, 'ask', ({ decisions, size }, state) => {
          const decided = takeDecisions(state.points, decisions);
          if ('code' in decided) return refuseReply(decided.code, decided.reason);
          return acceptReply({
            ...decided.update,
            asked: (state.asked ?? 0) + 1,
            ...(size === undefined ? {} : { chosenSize: size }),
          });
        }),
      },
      then: {
        targets: onwardTargets,
        route: (update, state) => nextNodeAfterStep({ ...state, ...update }),
      },
    }),
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof designReply>('design', {
      performer: 'person',
      instructions:
        'The plan is risky, for the reasons in risky. Read its design. Approve it, giving the digest shown, before its tasks are drafted; or change it, with feedback. A design that changes comes back to you.',
      input: (state) => {
        const proposal = requireKept(state.proposal, 'draft');
        return {
          risky: state.points.flatMap((point) => riskOf(point) ?? []),
          design: proposal.design,
          digest: designDigest(proposal),
        };
      },
      reply: {
        schema: designReply,
        judge: judgeAtRunPin(puni, 'design', ({ verdict, digest, feedback = '' }, state) => {
          if (verdict === 'approve') {
            return digest === designDigest(requireKept(state.proposal, 'draft'))
              ? acceptReply({ approvedDesign: digest })
              : refuseReply('another-digest', 'the digest is not the one of the design shown');
          }
          return feedback.trim() === ''
            ? refuseReply('empty-change', 'a design sent back needs feedback')
            : acceptReply({ feedback });
        }),
      },
      then: {
        targets: ['draft', ...onwardTargets],
        route: (update, state) =>
          update.feedback === undefined ? nextNodeAfterStep({ ...state, ...update }) : 'draft',
      },
    }),
  ];
}

/** The step `review`: the owner accepts, revises or abandons the draft with its points. */
export function reviewStep(puni: PuniPlanSdk): PuniPlanRunNode {
  const digestOf = (state: PuniPlanRunState) =>
    acceptedForm2Digest({
      plan: requireKept(state.proposal, 'draft'),
      points: state.points,
      replaces: state.replaces ?? [],
      reshaped: false,
      size: sizeNow(state),
    });
  return agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof reviewReply>('review', {
    performer: 'person',
    instructions:
      'Read the draft, its size and its points, those that need you first. Accept it, giving the digest shown, once no point is open and every change is seen in the draft; revise, with notes, decisions on points or both; or abandon, with notes that say why. A decision chooses an option, gives another answer, dismisses the point or defers it, with a reason.',
    input: (state) => ({
      size: sizeNow(state),
      confidence: planConfidence(state.points),
      draft: state.proposal,
      digest: digestOf(state),
      ...reviewInput(state.points, draftDigest(state)),
    }),
    reply: {
      schema: reviewReply,
      judge: judgeAtRunPin(puni, 'review', async (reply, state, turn) => {
        const { verdict, digest, notes = '', decisions = [] } = reply;
        if (digest !== digestOf(state)) {
          return refuseReply(
            'another-digest',
            'the digest is not the one of the draft and points shown',
          );
        }
        const by = turn.env.actor;
        const review: PuniStoredReview = {
          ...{ digest, verdict, by, at: turn.at },
          ...(notes.trim() === '' ? {} : { notes }),
        };
        const reviewed = { ...state, reviews: [...state.reviews, review] };
        const file = (end: Parameters<typeof documentOf>[2]) =>
          judgeFiled(
            state,
            documentOf(reviewed, turn.at, end, [turn.stamp]),
            turn.at,
            { reviews: [review] },
            turn.roots,
          );
        if (verdict === 'abandon') {
          return notes.trim() === ''
            ? refuseReply('empty-abandon', 'an abandoned plan needs notes that say why')
            : file({ outcome: 'abandoned', reason: notes });
        }
        if (verdict === 'accept') {
          const open = acceptProblem(state.points, draftDigest(state), { decisions, notes });
          if (open !== undefined) return refuseReply(open.code, open.reason);
          const { output } = await puni.navigator.plan.judge({
            input: {
              plan: requireKept(state.proposal, 'draft'),
              points: state.points,
              maxDays: valuesOf(state).leaf.maxDays,
              replaces: state.replaces ?? [],
            },
            env: turn.env,
          });
          if (output.problems.length > 0) return refuseProblems(output.problems);
          return file({ outcome: 'accepted', acceptance: { kind: 'owner', digest, by } });
        }
        if (decisions.length === 0 && notes.trim() === '') {
          return refuseReply('empty-change', 'a draft sent back needs decisions or notes');
        }
        const decided = takeDecisions(state.points, decisions);
        if ('code' in decided) return refuseReply(decided.code, decided.reason);
        return acceptReply({
          ...decided.update,
          reviews: [review],
          feedback: notes.trim() === '' ? undefined : notes,
        });
      }),
    },
    then: {
      targets: ['file', 'draft', ...onwardTargets],
      route: (update, state) => {
        if (update.filing !== undefined) return 'file';
        return update.feedback === undefined ? nextNodeAfterStep({ ...state, ...update }) : 'draft';
      },
    },
  });
}
