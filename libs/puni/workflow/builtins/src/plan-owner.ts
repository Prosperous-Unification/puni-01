import { acceptedForm2Digest, riskReasonOf } from '@puni-monorepo/shared-plan';
import {
  acceptProblem,
  followedOwnerDecisions,
  openPoints,
  type PuniWorkflowPoint,
  ownerDecisionSchema,
  planConfidence,
  rankedPoints,
  reviewInput,
  editedRelations,
  relationKindNames,
  relationReplySchema,
} from '@puni-monorepo/shared-points';
import type { PuniStoredDraftReview } from '@puni-monorepo/shared-records';
import { createAgentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { requireKept } from './closing';
import {
  acceptReply,
  designDigest,
  documentOf,
  planRunDraftDigest,
  judgePlanFiling,
  type PuniPlanSdk,
  refusedProblems,
  type PuniPlanRunState,
  isBudgetSpent,
  isDelegated,
  sizeNow,
  judgeAtRunPin,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  valuesOf,
} from './plan-run';
import * as reviewLimits from './plan-limits';
import {
  deliveryEvidenceOf,
  planningMergeAuthority,
  ownerQuestions,
  policyOf,
  settledPlanPoints,
} from './plan-size';
import { createMockupTask, questionsOf } from './plan-together';
import { refusedReply } from './reply-round';
import { readingsOf, shownForYes, summaryOf } from './together-state';

const decisionRound = (state: PuniPlanRunState) => `S${String(state.rounds.length + 1)}`;
const mergeChoice = type({ '+': 'reject', by: "'puni' | 'person'", words: /\S/u });
const askReply = type({
  '+': 'reject',
  decisions: ownerDecisionSchema.array(),
  'merges?': mergeChoice,
  'approvedDesign?': 'string',
  'size?': "'small' | 'normal' | 'risky'",
});
const designReply = type({
  '+': 'reject',
  verdict: "'approve' | 'change'",
  'digest?': 'string',
  'feedback?': 'string',
});
const feelReply = type({
  '+': 'reject',
  verdict: "'good' | 'change'",
  'said?': "'words' | 'reading'",
  'digest?': 'string',
  'feedback?': 'string',
  'decisions?': ownerDecisionSchema.array(),
  'merges?': mergeChoice,
});
const reviewReply = type({
  '+': 'reject',
  verdict: "'accept' | 'revise' | 'abandon'",
  digest: 'string',
  'notes?': 'string',
  'merges?': mergeChoice,
  'decisions?': ownerDecisionSchema.array(),
  'relate?': relationReplySchema.merge({ point: 'string > 0' }).onUndeclaredKey('reject').array(),
  'unrelate?': type({
    '+': 'reject',
    point: 'string > 0',
    kind: type.enumerated(...relationKindNames),
    to: 'string > 0',
  }).array(),
});

function mergeDecisionUpdate(
  state: PuniPlanRunState,
  merges: typeof mergeChoice.infer | undefined,
) {
  return merges === undefined
    ? {}
    : {
        merges,
        mergeDecision: { ...merges, round: decisionRound(state) },
      };
}

/** Records only personal, handed-out decisions and requests fresh authority for changed delivery bounds. */
export function createOwnerTasks(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof askReply>('ask', {
      performer: 'person',
      instructions:
        'Read the evidence for each point in needsYou. Choose an option, give another answer, or dismiss the point, with a reason. For a point marked requiredBy, give your personal decision with said words. Other points can be deferred or answered with said reading when an agent infers your answer. A reading is recorded as an agent decision. When mergeAuthority is shown, you may give merges with by (puni or person) and your own words for this plan. Leaving it out keeps the displayed policy. When a changed scope needs a new decision, choose who merges that work. You may set the size of the plan: small, normal or risky. A plan puni finds risky stays risky. Where designApproval is shown, you can also approve that design by returning its digest in approvedDesign.',
      input: (state) => ownerQuestions(state, questionsOf(state)),
      reply: {
        schema: askReply,
        judge: judgeAtRunPin(
          puni,
          'ask',
          ({ decisions, size, merges, approvedDesign }, state, turn) => {
            if (turn.env.actor.kind !== 'person' || turn.made.kind !== 'handedOut')
              return refusedReply('owner', 'a planning decision needs a personal owner reply');
            if (
              state.needsMergeDecision &&
              !merges &&
              state.settings?.strictnessSettings?.owner.sourceMergeGrant
            )
              return refusedReply('merge-scope', 'choose who merges the changed work in merges');
            if (
              approvedDesign !== undefined &&
              (sizeNow(state) !== 'risky' ||
                !state.proposal ||
                approvedDesign !== designDigest(state.proposal))
            )
              return refusedReply(
                'another-digest',
                'approve the risky design shown on this ticket',
              );
            const decided = takeFollowed(state, decisions);
            if ('code' in decided) return refusedReply(decided.code, decided.reason);
            const shown = ownerQuestions(state, questionsOf(state)).needsYou.map(({ id }) => id);
            return acceptReply({
              ...decided.update,
              ...mergeDecisionUpdate(state, merges),
              ...(approvedDesign === undefined
                ? {}
                : { approvedDesign: { digest: approvedDesign, round: decisionRound(state) } }),
              needsMergeDecision: false,
              asked: (state.asked ?? 0) + 1,
              shown: [...(state.shown ?? []), ...shown],
              ...(size === undefined ||
              (policyOf(state) !== undefined && sizeNow(state) === 'risky')
                ? {}
                : { chosenSize: size }),
            });
          },
        ),
      },
      then: 'route',
    }),
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof designReply>('design', {
      performer: 'person',
      instructions:
        'The plan is risky, for the reasons in risky. Read its design. Approve it, giving the digest shown, before its tasks are drafted; or change it, with feedback. A design that changes comes back to you.',
      input: (state) => {
        const proposal = requireKept(state.proposal, 'draft');
        return {
          risky: state.points.flatMap((point) => riskReasonOf(point) ?? []),
          design: proposal.design,
          digest: designDigest(proposal),
        };
      },
      reply: {
        schema: designReply,
        judge: judgeAtRunPin(puni, 'design', ({ verdict, digest, feedback = '' }, state, turn) => {
          if (turn.env.actor.kind !== 'person' || turn.made.kind !== 'handedOut')
            return refusedReply('owner', 'design approval requires a personal owner reply');
          if (verdict === 'approve') {
            return digest === designDigest(requireKept(state.proposal, 'draft'))
              ? acceptReply({ approvedDesign: { digest, round: decisionRound(state) } })
              : refusedReply('another-digest', 'the digest is not the one of the design shown');
          }
          return feedback.trim() === ''
            ? refusedReply('empty-change', 'a design sent back needs feedback')
            : acceptReply({ feedback });
        }),
      },
      then: {
        targets: ['draft', 'route'],
        route: (update) => (update.feedback === undefined ? 'route' : 'draft'),
      },
    }),
    createFeelTask(puni),
    createMockupTask(puni),
  ];
}

const feelText =
  "Read what is shown: mockup, the round of screens and pretend sessions made for you, with what it changed; or, where nothing is shown, summary, the written summary that says so. Beside it stand understanding and assumed, what PUNI understood and took for granted; readings, the answers an agent read out of your words; and choices, what a mockup cannot show: the points, and who merges the pieces, as shown under merges. Reply verdict good, with the digest shown and said words, to say yes; or change, with feedback: what to change, gathered from your comments on the canvas and what you said in chat. With either you may decide choices: decisions in the form ask takes, each with its own said, and merges, by puni or person, with your own words. A decision replaces what PUNI chose. A yes ends the interview and the plan is drafted. When concrete delivery bounds first appear or expand, a merge instruction needs a fresh decision on that work. The yes is the person's own, whatever the settings delegate: an agent passes it on and never gives it, and a yes said as a reading is refused, so ask the person. A yes to the summary may not also decide or change an answer read out of your words, which the summary holds: send that as a change, which makes a new summary.";

/**
 * The one yes of a run made together, to the mockup or, where nothing is shown, to the summary; or a
 * change, which makes a new round. Decisions and merges are taken with either verdict as ask takes
 * them, so one replaces what PUNI had chosen; none goes to the mockup step. The yes is the person's
 * own whatever the settings delegate: one said as a reading is refused.
 */
function createFeelTask(puni: PuniPlanSdk): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof feelReply>('feel', {
    performer: 'person',
    instructions: feelText,
    input: (state) => ({
      ...shownForYes(state),
      understanding: state.understanding,
      assumed: state.assumed ?? [],
      readings: readingsOf(state.points),
      mergeAuthority: planningMergeAuthority(state),
      choices: { points: rankedPoints(state.points), merges: planningMergeAuthority(state).by },
    }),
    reply: {
      schema: feelReply,
      judge: judgeAtRunPin(puni, 'feel', (reply, state, turn) => {
        const { verdict, said, digest, feedback = '', decisions = [], merges } = reply;
        const shown = shownForYes(state);
        if (verdict === 'good' && said !== 'words') {
          return said === 'reading'
            ? refusedReply(
                'reading',
                "a yes read out of the person's words is not theirs; ask the person, and send their yes with said words",
              )
            : refusedReply(
                'unsaid',
                "a yes says whose it is, and only the person's own words are taken: said words",
              );
        }
        if (verdict === 'good' && digest !== shown.digest) {
          return refusedReply('another-digest', 'the digest is not the one of what is shown now');
        }
        if (verdict === 'change' && feedback.trim() === '') {
          return refusedReply('empty-change', 'a change says what to change, in feedback');
        }
        const decided = takeFollowed(state, decisions);
        if ('code' in decided) return refusedReply(decided.code, decided.reason);
        if (
          (merges !== undefined || decisions.length > 0 || verdict === 'good') &&
          (turn.env.actor.kind !== 'person' || turn.made.kind !== 'handedOut')
        )
          return refusedReply('owner', 'the approval needs a personal owner reply');
        const update = { ...decided.update, ...mergeDecisionUpdate(state, merges) };
        if (verdict === 'change') return acceptReply({ ...update, change: feedback });
        const summary = 'summary' in shown ? shown.summary : undefined;
        if (summary !== undefined && summaryOf({ ...state, ...update }) !== summary) {
          return refusedReply(
            'reading-with-yes',
            "this yes also decides an answer read out of the person's words, which the summary holds; send it as a change, which makes a new summary",
          );
        }
        const approval = { by: turn.env.actor, at: turn.at, digest: shown.digest, summary };
        const points = policyOf(state)?.owner.requireInterviewApproval
          ? settledPlanPoints(update.points, { ...state, ...update, approval })
          : update.points;
        return acceptReply({ ...update, approval, points });
      }),
    },
    then: 'route',
  });
}

/** Applies a person's decisions using the pinned approval policy before reopening dependent points. */
export function takeFollowed(
  state: Pick<PuniPlanRunState, 'points' | 'flagged'> & Partial<Pick<PuniPlanRunState, 'settings'>>,
  decisions: Parameters<typeof followedOwnerDecisions>[1],
):
  | { code: string; reason: string }
  | { update: PuniPlanRunUpdate & { points: readonly PuniWorkflowPoint[] } } {
  return followedOwnerDecisions(state, decisions, {
    requiresPersonalDecision: policyOf(state) !== undefined,
  });
}

/** Binds personal acceptance to the same settings, delivery target and instruction round as filing. */
export function createReviewTask(puni: PuniPlanSdk): PuniPlanRunTask {
  const digestOf = (state: PuniPlanRunState) =>
    acceptedForm2Digest({
      ...deliveryEvidenceOf(state),
      plan: requireKept(state.proposal, 'draft'),
      points: state.points,
      replaces: state.replaces ?? [],
      reshaped: false,
      mergeDecision: state.mergeDecision,
      proofs: state.proofs,
      size: sizeNow(state),
    });
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof reviewReply>('review', {
    performer: 'person',
    instructions:
      'Read the draft, its size and its points, those that need you first, then those the run decided for you (decidedForYou), which your acceptance ratifies and a decision of yours replaces. Make one of the moves in choices, each with the digest shown: accept, with nothing else, which is offered once no point is open and every change is seen in the draft; revise, with notes, decisions on points, relations to add (relate) or take away (unrelate), or any of them; or abandon, with notes that say why. Give your decision and reason for each required point in your own words. A change you request needs a draft and a verification. A revision may also give merges with by (puni or person) and your words authorizing that choice for this plan. limits says which review this is of maxReviews. droppedLowImpact counts the points found after lowImpactPointsAfter reviews with an impact below lowImpactBelow: they were dropped, and are not in the plan. At the last review, a revision can resolve outstanding required points. Accept once their approvals and evidence hold on the draft shown.',
    input: (given) => {
      const state = reviewLimits.shownAtReview(given);
      return {
        limits: reviewLimits.limitsInput(given),
        mergeAuthority: planningMergeAuthority(state),
        stops: state.stops,
        ...(isDelegated(state) ? { budgetSpent: isBudgetSpent(state) } : {}),
        toLookAtAgain: state.flagged ?? [],
        decidedForYou: state.points
          .filter(({ resolution }) => resolution?.by === 'delegate')
          .map(({ id }) => id),
        size: sizeNow(state),
        confidence: planConfidence(state.points),
        draft: state.proposal,
        digest: digestOf(state),
        choices: reviewLimits.reviewChoices(state),
        ...reviewInput(state.points, planRunDraftDigest(state)),
      };
    },
    reply: {
      schema: reviewReply,
      judge: judgeAtRunPin(puni, 'review', async (reply, given, turn) => {
        const required = openPoints(reviewLimits.reviewedPoints(given), planRunDraftDigest(given));
        if (
          reply.verdict === 'revise' &&
          reviewLimits.isLastReview(given) &&
          !(
            (reply.decisions?.length ?? 0) > 0 &&
            reply.decisions?.every(({ point }) => required.some(({ id }) => id === point)) &&
            !reply.notes &&
            !reply.relate?.length &&
            !reply.unrelate?.length
          )
        ) {
          return refusedReply(
            'review-limit',
            `this is review ${String(given.reviews.length + 1)}, the last the settings allow (review.maxReviews). Available choices: ${reviewLimits.reviewChoices(reviewLimits.shownAtReview(given)).join(', ')}`,
          );
        }
        const state = reviewLimits.shownAtReview(given);
        const { verdict, digest, notes = '', decisions = [] } = reply;
        const edits = (reply.relate ?? []).length + (reply.unrelate ?? []).length;
        if (verdict !== 'revise' && (edits > 0 || reply.merges !== undefined)) {
          return refusedReply(
            'accept-alone',
            'change merge authority or relations by sending the draft back',
          );
        }
        if (digest !== digestOf(state)) {
          return refusedReply(
            'another-digest',
            'the digest is not the one of the draft and points shown',
          );
        }
        const by = turn.env.actor;
        if (by.kind !== 'person' || turn.made.kind !== 'handedOut')
          return refusedReply('owner', 'review requires a personal owner reply');
        const review: PuniStoredDraftReview = {
          ...{ digest, verdict, by, at: turn.at },
          ...(notes.trim() === '' ? {} : { notes }),
        };
        const reviewed = { ...state, reviews: [...state.reviews, review] };
        const file = (end: Parameters<typeof documentOf>[2]) =>
          judgePlanFiling(
            state,
            documentOf(reviewed, turn.at, end, [turn.stamp]),
            turn.at,
            { reviews: [review], points: state.points },
            turn.roots,
          );
        if (verdict === 'abandon') {
          return notes.trim() === ''
            ? refusedReply('empty-abandon', 'an abandoned plan needs notes that say why')
            : file({ outcome: 'abandoned', reason: notes });
        }
        if (verdict === 'accept') {
          const open = acceptProblem(state.points, planRunDraftDigest(state), { decisions, notes });
          if (open !== undefined) return refusedReply(open.code, open.reason);
          const { output } = await puni.navigator.plan.judge({
            input: {
              plan: requireKept(state.proposal, 'draft'),
              points: state.points,
              maxDays: valuesOf(state).leaf.maxDays,
              replaces: state.replaces ?? [],
            },
            env: turn.env,
          });
          if (output.problems.length > 0) return refusedProblems(output.problems);
          return file({ outcome: 'accepted', acceptance: { kind: 'owner', digest, by } });
        }
        const { relate = [], unrelate = [] } = reply;
        const relating = relate.length + unrelate.length > 0;
        if (
          decisions.length === 0 &&
          notes.trim() === '' &&
          !relating &&
          reply.merges === undefined
        ) {
          return refusedReply(
            'empty-change',
            'a draft sent back needs decisions, notes or relations',
          );
        }
        const related = editedRelations(state.points, { relate, unrelate });
        if ('problem' in related) return refusedReply('relations', related.problem);
        const decided = takeFollowed({ ...state, points: related.points }, decisions);
        if ('code' in decided) return refusedReply(decided.code, decided.reason);
        return acceptReply({
          ...decided.update,
          ...mergeDecisionUpdate(state, reply.merges),
          reviews: [review],
          feedback: notes.trim() === '' ? undefined : notes,
        });
      }),
    },
    then: {
      targets: ['file', 'draft', 'route'],
      route: (update) => {
        if (update.filing !== undefined) return 'file';
        return update.feedback === undefined ? 'route' : 'draft';
      },
    },
  });
}
