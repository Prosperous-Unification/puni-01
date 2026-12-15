import {
  percentText,
  type PuniPercent,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';

/** From this impact a point is risky unless it recommends an option at least {@link riskyBelow} likely. */
export const riskyFrom: PuniPercent = 80;

export const riskyBelow: PuniPercent = 70;

const isInOwnersWords = ({ said, resolution }: PuniWorkflowPoint): boolean =>
  said === 'words' && resolution?.by === 'owner';

/**
 * A point the owner resolved in their own words is risky only for an option that cannot be undone;
 * one an agent read out of their words is risky as one no owner answered.
 */
export function riskReasonOf(point: PuniWorkflowPoint): string | undefined {
  const { options, recommended, resolution, impact = 0, confidence = 0 } = point;
  const chosen = resolution?.outcome === 'chosen' ? resolution.option : undefined;
  const lasting = options.find(
    ({ id, reversible }) => !reversible && (id === recommended || id === chosen),
  );
  if (lasting !== undefined) return `${point.id}: its option ${lasting.id} cannot be undone`;
  if (impact < riskyFrom || isInOwnersWords(point)) return undefined;
  return recommended === undefined
    ? `${point.id}: impact ${percentText(impact)} and no recommendation`
    : confidence < riskyBelow
      ? `${point.id}: impact ${percentText(impact)} and a recommendation of ${percentText(confidence)}`
      : undefined;
}
