import { acceptedForm2Digest, riskReasonOf } from '@puni-monorepo/shared-plan';
import {
  acceptProblem,
  openPoints,
  needsOwner,
  ownerDecisionSchema,
  planConfidence,
  rankedPoints,
  reviewInput,
  editedRelations,
  followChanges,
  relationKindNames,
  relationReplySchema,
  takeDecisions,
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
import { isLastReview, reviewedPoints, reviewLimitsOf } from './plan-limits';
import { askRoundsOf } from './plan-size';
import { createMockupTask, questionsOf } from './plan-together';
import { refusedReply } from './reply-round';
import { readingsOf, shownForYes, summaryOf } from './together-state';

const askReply = type({
  '+': 'reject',
  decisions: ownerDecisionSchema.array(),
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
  'merges?': { '+': 'reject', by: "'puni' | 'person'", words: 'string > 0' },
});
const reviewReply = type({
  '+': 'reject',
  verdict: "'accept' | 'revise' | 'abandon'",
  digest: 'string',
  'notes?': 'string',
  'decisions?': ownerDecisionSchema.array(),
  'relate?': relationReplySchema.merge({ point: 'string > 0' }).onUndeclaredKey('reject').array(),
  'unrelate?': type({
    '+': 'reject',
    point: 'string > 0',
    kind: type.enumerated(...relationKindNames),
    to: 'string > 0',
  }).array(),
});

function reviewChoices(state: PuniPlanRunState): readonly ('accept' | 'revise' | 'abandon')[] {
  if (isLastReview(state)) return ['accept', 'abandon'];
  const open = openPoints(state.points, planRunDraftDigest(state));
  return open.length === 0 ? ['accept', 'revise', 'abandon'] : ['revise', 'abandon'];
}

/** The state as its review shows it, with the points of {@link reviewedPoints}. */
const shownAtReview = (state: PuniPlanRunState): PuniPlanRunState => ({
  ...state,
  points: reviewedPoints(state),
});

function limitsInput(state: PuniPlanRunState) {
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

export function createOwnerTasks(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
  return [
    createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof askReply>('ask', {
      performer: 'person',
      instructions:
        "Decide the points in needsYou, the first first: choose an option, give another answer, dismiss it or defer it, each with a reason. Decide as many as you like; the rest wait for the draft. Say whose answer each is with said: words where it is your own answer, reading where an agent read it out of what you said. A reading is recorded as an agent's decision, which your acceptance ratifies; only your own words keep a point of high impact and low confidence from making the plan risky. You may set the size of the plan: small, normal or risky. A plan puni finds risky stays risky.",
      input: (state) => {
        const size = sizeNow(state);
        return {
          size,
          confidence: planConfidence(state.points),
          round: (state.asked ?? 0) + 1,
          rounds: askRoundsOf(size, valuesOf(state)),
          needsYou: questionsOf(state),
          resolved: rankedPoints(state.points.filter((point) => !needsOwner(point))),
        };
      },
      reply: {
        schema: askReply,
        judge: judgeAtRunPin(puni, 'ask', ({ decisions, size }, state) => {
          const decided = takeFollowed(state, decisions);
          if ('code' in decided) return refusedReply(decided.code, decided.reason);
          const shown = questionsOf(state).map(({ id }) => id);
          return acceptReply({
            ...decided.update,
            asked: (state.asked ?? 0) + 1,
            shown: [...(state.shown ?? []), ...shown],
            ...(size === undefined ? {} : { chosenSize: size }),
          });
        }),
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
        judge: judgeAtRunPin(puni, 'design', ({ verdict, digest, feedback = '' }, state) => {
          if (verdict === 'approve') {
            return digest === designDigest(requireKept(state.proposal, 'draft'))
              ? acceptReply({ approvedDesign: digest })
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
  "Read what is shown: mockup, the round of screens and pretend sessions made for you, with what it changed; or, where nothing is shown, summary, the written summary that says so. Beside it stand understanding and assumed, what PUNI understood and took for granted; readings, the answers an agent read out of your words; and choices, what a mockup cannot show: the points, and who merges the pieces, PUNI unless you said that you merge. Reply verdict good, with the digest shown and said words, to say yes; or change, with feedback: what to change, gathered from your comments on the canvas and what you said in chat. With either you may decide choices: decisions in the form ask takes, each with its own said, and merges, by puni or person, with your own words. A decision replaces what PUNI chose. A yes ends the asking for good: nothing is asked again, and the plan is drafted. The yes is the person's own, whatever the settings delegate: an agent passes it on and never gives it, and a yes said as a reading is refused, so ask the person. A yes to the summary may not also decide or change an answer read out of your words, which the summary holds: send that as a change, which makes a new summary.";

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
      choices: { points: rankedPoints(state.points), merges: state.merges?.by ?? 'puni' },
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
        const update = { ...decided.update, ...(merges === undefined ? {} : { merges }) };
        if (verdict === 'change') return acceptReply({ ...update, change: feedback });
        const summary = 'summary' in shown ? shown.summary : undefined;
        if (summary !== undefined && summaryOf({ ...state, ...update }) !== summary) {
          return refusedReply(
            'reading-with-yes',
            "this yes also decides an answer read out of the person's words, which the summary holds; send it as a change, which makes a new summary",
          );
        }
        const approval = { by: turn.env.actor, at: turn.at, digest: shown.digest, summary };
        return acceptReply({ ...update, approval });
      }),
    },
    then: 'route',
  });
}

/** Takes the person's decisions as ask, feel and review do: one replaces what PUNI had chosen. */
export function takeFollowed(
  state: Pick<PuniPlanRunState, 'points' | 'flagged'>,
  decisions: Parameters<typeof takeDecisions>[1],
) {
  const decided = takeDecisions(state.points, decisions);
  if ('code' in decided) return decided;
  const after = decided.update.points ?? state.points;
  const { points, flagged } = followChanges(state.points, after);
  const now = new Set(decisions.map(({ point }) => point));
  const kept = (state.flagged ?? []).filter(({ id }) => !now.has(id));
  const all = [...kept, ...flagged.filter(({ id }) => !kept.some((one) => one.id === id))];
  return { ...decided, update: { ...decided.update, points, flagged: all } };
}

export function createReviewTask(puni: PuniPlanSdk): PuniPlanRunTask {
  const digestOf = (state: PuniPlanRunState) =>
    acceptedForm2Digest({
      plan: requireKept(state.proposal, 'draft'),
      points: state.points,
      replaces: state.replaces ?? [],
      reshaped: false,
      size: sizeNow(state),
    });
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof reviewReply>('review', {
    performer: 'person',
    instructions:
      "Read the draft, its size and its points, those that need you first, then those the run decided for you (decidedForYou), which your acceptance ratifies and a decision of yours replaces. Make one of the moves in choices, each with the digest shown: accept, with nothing else, which is offered once no point is open and every change is seen in the draft; revise, with notes, decisions on points, relations to add (relate) or take away (unrelate), or any of them; or abandon, with notes that say why. A decision chooses an option, gives another answer, dismisses the point or defers it, with a reason, and may say whose answer it is: said words for your own, said reading for an agent's reading of what you said, which is recorded as decided for you; only your own words keep a point of high impact and low confidence from making the plan risky. limits says which review this is of maxReviews. droppedLowImpact counts the points found after lowImpactPointsAfter reviews with an impact below lowImpactBelow: they were dropped, and are not in the plan. Where lastReview is true, the hard limit of reviews is reached: revise is not offered, every point still open is deferred to you with a reason that says so, and accept is offered.",
    input: (given) => {
      const state = shownAtReview(given);
      return {
        limits: limitsInput(given),
        ...(isDelegated(state) ? { budgetSpent: isBudgetSpent(state) } : {}),
        toLookAtAgain: state.flagged ?? [],
        decidedForYou: state.points
          .filter(({ resolution }) => resolution?.by === 'delegate')
          .map(({ id }) => id),
        size: sizeNow(state),
        confidence: planConfidence(state.points),
        draft: state.proposal,
        digest: digestOf(state),
        choices: reviewChoices(state),
        ...reviewInput(state.points, planRunDraftDigest(state)),
      };
    },
    reply: {
      schema: reviewReply,
      judge: judgeAtRunPin(puni, 'review', async (reply, given, turn) => {
        if (reply.verdict === 'revise' && isLastReview(given)) {
          return refusedReply(
            'review-limit',
            `this is review ${String(given.reviews.length + 1)}, the last the settings allow (review.maxReviews); accept or abandon`,
          );
        }
        const state = shownAtReview(given);
        const { verdict, digest, notes = '', decisions = [] } = reply;
        const edits = (reply.relate ?? []).length + (reply.unrelate ?? []).length;
        if (verdict !== 'revise' && edits > 0) {
          return refusedReply(
            'accept-alone',
            'relations are changed only by sending the draft back',
          );
        }
        if (digest !== digestOf(state)) {
          return refusedReply(
            'another-digest',
            'the digest is not the one of the draft and points shown',
          );
        }
        const by = turn.env.actor;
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
        if (decisions.length === 0 && notes.trim() === '' && !relating) {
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
