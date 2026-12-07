import {
  acceptedForm2Digest,
  riskReasonOf,
  riskyBelow,
  riskyFrom,
} from '@puni-monorepo/shared-plan';
import {
  acceptProblem,
  openPoints,
  needsOwner,
  ownerDecisionSchema,
  planConfidence,
  rankForOwner,
  rankPoints,
  reviewInput,
  editRelations,
  followChanges,
  relationKindNames,
  relationReplySchema,
  takeDecisions,
} from '@puni-monorepo/shared-points';
import type { PuniStoredDraftReview } from '@puni-monorepo/shared-records';
import { agentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { requireKept } from './closing';
import {
  acceptReply,
  designDigest,
  documentOf,
  planRunDraftDigest,
  judgePlanFiling,
  type PuniPlanSdk,
  refuseProblems,
  type PuniPlanRunState,
  isBudgetSpent,
  isDelegated,
  sizeNow,
  judgeAtRunPin,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  valuesOf,
} from './plan-run';
import { askRoundsOf } from './plan-size';
import { refuseReply } from './reply-round';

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

/** The moves the owner of `state`'s draft may make now: accepting waits until no point is open. */
export function reviewChoices(
  state: PuniPlanRunState,
): readonly ('accept' | 'revise' | 'abandon')[] {
  const open = openPoints(state.points, planRunDraftDigest(state));
  return open.length === 0 ? ['accept', 'revise', 'abandon'] : ['revise', 'abandon'];
}

/** The steps `ask` and `design`, which the owner performs. */
export function ownerTasks(puni: PuniPlanSdk): readonly PuniPlanRunTask[] {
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
          rounds: askRoundsOf(size, valuesOf(state)),
          needsYou: rankForOwner(state.points, { impact: riskyFrom, p: riskyBelow }),
          resolved: rankPoints(state.points.filter((point) => !needsOwner(point))),
        };
      },
      reply: {
        schema: askReply,
        judge: judgeAtRunPin(puni, 'ask', ({ decisions, size }, state) => {
          const decided = takeFollowed(state, decisions);
          if ('code' in decided) return refuseReply(decided.code, decided.reason);
          return acceptReply({
            ...decided.update,
            asked: (state.asked ?? 0) + 1,
            ...(size === undefined ? {} : { chosenSize: size }),
          });
        }),
      },
      then: 'route',
    }),
    agentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof designReply>('design', {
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
              : refuseReply('another-digest', 'the digest is not the one of the design shown');
          }
          return feedback.trim() === ''
            ? refuseReply('empty-change', 'a design sent back needs feedback')
            : acceptReply({ feedback });
        }),
      },
      then: {
        targets: ['draft', 'route'],
        route: (update) => (update.feedback === undefined ? 'route' : 'draft'),
      },
    }),
  ];
}

/**
 * The owner's `decisions` taken on the points of `state`, with what they reach: points that assume
 * a decision now changed are open again, and points that relate to one otherwise are flagged, with
 * those flagged before and not decided now. See `followChanges`.
 */
function takeFollowed(state: PuniPlanRunState, decisions: Parameters<typeof takeDecisions>[1]) {
  const decided = takeDecisions(state.points, decisions);
  if ('code' in decided) return decided;
  const after = decided.update.points ?? state.points;
  const { points, flagged } = followChanges(state.points, after);
  const now = new Set(decisions.map(({ point }) => point));
  const kept = (state.flagged ?? []).filter(({ id }) => !now.has(id));
  const all = [...kept, ...flagged.filter(({ id }) => !kept.some((one) => one.id === id))];
  return { ...decided, update: { ...decided.update, points, flagged: all } };
}

/** The step `review`: the owner accepts, revises or abandons the draft with its points. */
export function reviewTask(puni: PuniPlanSdk): PuniPlanRunTask {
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
      'Read the draft, its size and its points, those that need you first, then those the run decided for you (decidedForYou), which your acceptance ratifies and a decision of yours replaces. Make one of the moves in choices, each with the digest shown: accept, with nothing else, which is offered once no point is open and every change is seen in the draft; revise, with notes, decisions on points, relations to add (relate) or take away (unrelate), or any of them; or abandon, with notes that say why. A decision chooses an option, gives another answer, dismisses the point or defers it, with a reason.',
    input: (state) => ({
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
    }),
    reply: {
      schema: reviewReply,
      judge: judgeAtRunPin(puni, 'review', async (reply, state, turn) => {
        const { verdict, digest, notes = '', decisions = [] } = reply;
        const edits = (reply.relate ?? []).length + (reply.unrelate ?? []).length;
        if (verdict !== 'revise' && edits > 0) {
          return refuseReply(
            'accept-alone',
            'relations are changed only by sending the draft back',
          );
        }
        if (digest !== digestOf(state)) {
          return refuseReply(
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
            { reviews: [review] },
            turn.roots,
          );
        if (verdict === 'abandon') {
          return notes.trim() === ''
            ? refuseReply('empty-abandon', 'an abandoned plan needs notes that say why')
            : file({ outcome: 'abandoned', reason: notes });
        }
        if (verdict === 'accept') {
          const open = acceptProblem(state.points, planRunDraftDigest(state), { decisions, notes });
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
        const { relate = [], unrelate = [] } = reply;
        const relating = relate.length + unrelate.length > 0;
        if (decisions.length === 0 && notes.trim() === '' && !relating) {
          return refuseReply(
            'empty-change',
            'a draft sent back needs decisions, notes or relations',
          );
        }
        const related = editRelations(state.points, { relate, unrelate });
        if ('problem' in related) return refuseReply('relations', related.problem);
        const decided = takeFollowed({ ...state, points: related.points }, decisions);
        if ('code' in decided) return refuseReply(decided.code, decided.reason);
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
