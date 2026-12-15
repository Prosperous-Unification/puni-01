import { needsOwner } from '@puni-monorepo/shared-points';
import { lastValueChannel, requireKept } from './closing';
import type { PuniPlanRunState, PuniPlanStageReason } from './plan-run';
import { askRoundsOf, sizeOf } from './plan-size';

/** What a run made together keeps of its interview. */
export const togetherChannels = {
  /** The rounds of answers the follow step has read: the first follow reads none. */
  followed: lastValueChannel<number>(),
  /** The ids of the questions the person was shown, so that one left unanswered is not asked again. */
  shown: lastValueChannel<readonly string[]>(),
  /** Who merges the pieces, as the person last said it in the interview, in their own words. */
  merges: lastValueChannel<{ readonly by: 'puni' | 'person'; readonly words: string }>(),
};

/**
 * Where the interview of a run made together goes next, or nothing once it is over. Asking is over
 * for good once a draft exists, before rounds or questions are looked at: a point found after it is
 * settled by the bars of `autonomy.accept`, never asked though rounds are left.
 */
export function togetherStage(state: PuniPlanRunState): PuniPlanStageReason | undefined {
  const { values } = requireKept(state.settings, 'settings');
  if (values.together !== true || state.proposal !== undefined) return undefined;
  const { points } = state;
  if (points.some(({ impact }) => impact === undefined)) return 'unscored-points';
  const asked = state.asked ?? 0;
  if (state.followed !== asked) return 'answers-to-follow';
  const shown = new Set(state.shown ?? []);
  const isUnshown = points.some((point) => needsOwner(point) && !shown.has(point.id));
  const size = sizeOf(points, values.stress.ownerAt, state.chosenSize);
  return isUnshown && asked < askRoundsOf(size, values) ? 'questions-to-ask' : undefined;
}
