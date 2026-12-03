import {
  type InspectionTarget,
  type InspectionWork,
  leaveReason,
  measureRound,
  needsScore,
  totalImpact,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { ordinalOf, ownerIsWaitedFor } from './step';

/** Whether nobody is asked anything, not even to finish. */
export function nobodyIsAsked({ interview, acceptance }: InspectSettings): boolean {
  return interview.mode === 'none' && acceptance === 'waived';
}

/** Whether a question waits for a score. */
export function scoresAreDue({ questions }: InspectionDocument): boolean {
  return questions.some(needsScore);
}

/** Whether the owner finished and nothing waits for them. */
export function isFinished(document: InspectionDocument): boolean {
  return document.decision?.by === 'owner' && !ownerIsWaitedFor(document);
}

/**
 * Whether the rounds start again: there are rounds left, and the answers since the last one invalidated
 * more of the impact than `interview.reopenAt`.
 */
export function roundsReopen(document: InspectionDocument, settings: InspectSettings): boolean {
  if (document.rounds.length >= settings.maxRounds) return false;
  const asked = document.stamps.findLast(({ node }) => node === 'ask');
  const since = asked === undefined ? 0 : ordinalOf(asked.id);
  const recent = new Set(
    document.answers.filter(({ stamp }) => ordinalOf(stamp) > since).map(({ id }) => id),
  );
  const standing = document.questions.filter(({ status }) => status !== 'moot');
  const invalidated = standing.filter(({ invalidatedBy }) => recent.has(invalidatedBy ?? ''));
  return totalImpact(invalidated) > settings.interview.reopenAt * totalImpact(standing);
}

/** `document` with the round of `made` kept as it now stands; `direction` is what its scores led to. */
export function keepRound(
  document: InspectionDocument,
  made: Pick<InspectionDocument['rounds'][number], 'stamps' | 'revisions'>,
  settings: InspectSettings,
  direction?: InspectionDocument['rounds'][number]['direction'],
): InspectionDocument {
  const { questions, rounds } = document;
  return {
    ...document,
    rounds: [
      ...rounds,
      {
        number: rounds.length + 1,
        snapshot: questions.map(({ id, version, impact, forecast, recommended, status }) => ({
          question: id,
          version,
          ...(impact === undefined ? {} : { impact }),
          ...(forecast === undefined ? {} : { forecast }),
          ...(recommended === undefined ? {} : { recommended }),
          status,
        })),
        measures: measureRound(questions, rounds.at(-1)?.snapshot, settings),
        ...(direction === undefined ? {} : { direction }),
        ...made,
      },
    ],
  };
}

/** `document` with the rounds left by `reason`. */
export function leaveRounds(
  document: InspectionDocument,
  reason: InspectionDocument['leftRounds'][number]['reason'],
): InspectionDocument {
  const left = { reason, afterRound: document.rounds.length };
  return { ...document, leftRounds: [...document.leftRounds, left] };
}

/**
 * Where everything scored leads. Without a round under way (`asking`), the rounds cannot go on; they
 * can only start again.
 */
export function routeScored(
  document: InspectionDocument,
  asking: InspectionWork['asking'],
  settings: InspectSettings,
  direction?: InspectionDocument['rounds'][number]['direction'],
  scored?: string,
): { readonly document: InspectionDocument; readonly to: InspectionTarget } {
  let routed = document;
  if (asking !== undefined) {
    const stamps = scored === undefined ? [asking.stamp] : [asking.stamp, scored];
    routed = keepRound(routed, { stamps, revisions: asking.revisions }, settings, direction);
    const reason = leaveReason(routed.rounds, asking.saturated, settings);
    if (reason === undefined) return { document: routed, to: 'ask' };
    routed = leaveRounds(routed, reason);
  }
  if (roundsReopen(routed, settings)) return { document: routed, to: 'ask' };
  if (isFinished(routed) || nobodyIsAsked(settings)) return { document: routed, to: 'conclude' };
  return { document: routed, to: 'interview' };
}
