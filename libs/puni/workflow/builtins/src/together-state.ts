import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import type { PuniMockup } from '@puni-monorepo/shared-plan';
import { needsOwner, type PuniWorkflowPoint, rankedPoints } from '@puni-monorepo/shared-points';
import type { PuniStoredDraftReview } from '@puni-monorepo/shared-records';
import { lastValueChannel, requireKept } from './closing';
import type { PuniPlanRunState, PuniPlanStageReason } from './plan-run';
import { askRoundsOf, sizeOf } from './plan-size';

/** A thing the work shows the person, as follow names it: a screen on a canvas or a command. */
export interface PuniShownThing {
  readonly kind: 'screen' | 'command';
  readonly name: string;
}

/** The yes, given by the person to the digest they were shown, and the summary it was given to. */
export interface PuniTogetherApproval {
  readonly by: PuniStoredDraftReview['by'];
  readonly at: string;
  readonly digest: string;
  readonly summary?: string | undefined;
}

/** What a run made together keeps of its interview. */
export const togetherChannels = {
  /** The rounds of answers the follow step has read: the first follow reads none. */
  followed: lastValueChannel<number>(),
  /** The ids of the questions the person was shown, so that one left unanswered is not asked again. */
  shown: lastValueChannel<readonly string[]>(),
  /** Who merges the pieces, as the person last said it, in the interview or beside the yes, in their own words. */
  merges: lastValueChannel<{ readonly by: 'puni' | 'person'; readonly words: string }>(),
  /** What follow last said PUNI understands of the work. */
  understanding: lastValueChannel<string>(),
  /** What follow last said PUNI assumes. */
  assumed: lastValueChannel<readonly string[]>(),
  /** What follow last named for the person to see: none, and the person reads the summary. */
  shows: lastValueChannel<readonly PuniShownThing[]>(),
  /** The last round of the mockup step, its digest and its number. */
  mockupRound: lastValueChannel<PuniMockup & { readonly digest: string; readonly round: number }>(),
  /** What the person last asked to change, till the mockup step or follow takes it. */
  change: lastValueChannel<string>(),
  /** The one yes: once given, nothing is asked again. */
  approval: lastValueChannel<PuniTogetherApproval>(),
};

/**
 * Where the interview of a run made together goes next, or nothing once it is over. Asking is over
 * for good once the person's yes is given or a draft exists, before rounds or questions are looked
 * at: a point found after it is settled by the bars of `autonomy.accept`, never asked though rounds
 * are left. With the interview done, the mockup step makes a round where follow named something to
 * show and the last round is missing or asked to change; a change to a summary goes to follow. Then
 * the person is asked for the yes, also when no question was asked.
 */
export function togetherStage(state: PuniPlanRunState): PuniPlanStageReason | undefined {
  const { values } = requireKept(state.settings, 'settings');
  const isOver = state.proposal !== undefined || state.approval !== undefined;
  if (values.together !== true || isOver) return undefined;
  const { points } = state;
  if (points.some(({ impact }) => impact === undefined)) return 'unscored-points';
  const asked = state.asked ?? 0;
  if (state.followed !== asked) return 'answers-to-follow';
  const isShowing = (state.shows ?? []).length > 0;
  if (state.change !== undefined && !isShowing) return 'change-to-follow';
  const shown = new Set(state.shown ?? []);
  const isUnshown = points.some((point) => needsOwner(point) && !shown.has(point.id));
  const size = sizeOf(points, values.stress.ownerAt, state.chosenSize);
  if (isUnshown && asked < askRoundsOf(size, values)) return 'questions-to-ask';
  if (isShowing && (state.mockupRound === undefined || state.change !== undefined)) {
    return 'mockup-to-make';
  }
  return 'yes-awaited';
}

/** The points an agent read out of the person's words: before the yes, nothing else is a delegate's. */
export const readingsOf = (points: readonly PuniWorkflowPoint[]): readonly PuniWorkflowPoint[] =>
  rankedPoints(points.filter(({ resolution }) => resolution?.by === 'delegate'));

function readingLine(point: PuniWorkflowPoint): string {
  const { outcome, option, text, reason } = requireKept(point.resolution, `${point.id} resolution`);
  const answer =
    outcome === 'chosen'
      ? (point.options.find(({ id }) => id === option)?.text ?? String(option))
      : (text ?? outcome);
  return `- ${point.id} ${point.title}: ${answer}. ${reason}`;
}

/**
 * The written summary the person says yes to where nothing is shown: what PUNI understood and
 * assumed, what an agent read out of the person's words, and that nothing will be shown. It holds no
 * choice, so a choice decided with the yes leaves it as it was.
 */
export function summaryOf(state: PuniPlanRunState): string {
  const listed = (lines: readonly string[]) => (lines.length === 0 ? ['- nothing'] : lines);
  return [
    `Understood: ${state.understanding ?? 'nothing was said'}`,
    '',
    'Assumed:',
    ...listed((state.assumed ?? []).map((line) => `- ${line}`)),
    '',
    'Read out of your words:',
    ...listed(readingsOf(state.points).map(readingLine)),
    '',
    'Nothing will be shown: this summary is what you say yes to.',
  ].join('\n');
}

const summaryDigest = (summary: string): string => digestOfDraft({ summary });

/** What the person is shown for the yes, and the digest the yes must give. */
export function shownForYes(
  state: PuniPlanRunState,
):
  | { readonly mockup: PuniMockup & { readonly round: number }; readonly digest: string }
  | { readonly summary: string; readonly digest: string } {
  if ((state.shows ?? []).length === 0) {
    const summary = summaryOf(state);
    return { summary, digest: summaryDigest(summary) };
  }
  const { digest, ...mockup } = requireKept(state.mockupRound, 'mockup round');
  return { mockup, digest };
}
