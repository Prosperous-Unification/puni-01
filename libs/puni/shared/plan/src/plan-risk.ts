import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';

/** A point of this impact or more makes a plan risky unless it recommends an option at least {@link riskyBelow} likely. */
export const riskyFrom = 8;

/** See {@link riskyFrom}. */
export const riskyBelow = 0.7;

/**
 * Why `point` makes its plan risky, or `undefined`: the option it recommends or the one chosen
 * cannot be undone, or it is of impact {@link riskyFrom} or more with no recommendation or one
 * under {@link riskyBelow}.
 */
export function riskReasonOf(point: PuniWorkflowPoint): string | undefined {
  const { options, recommended, resolution, impact = 0, confidence = 0 } = point;
  const chosen = resolution?.outcome === 'chosen' ? resolution.option : undefined;
  const lasting = options.find(
    ({ id, reversible }) => !reversible && (id === recommended || id === chosen),
  );
  if (lasting !== undefined) return `${point.id}: its option ${lasting.id} cannot be undone`;
  if (impact < riskyFrom) return undefined;
  return recommended === undefined
    ? `${point.id}: impact ${String(impact)} and no recommendation`
    : confidence < riskyBelow
      ? `${point.id}: impact ${String(impact)} and a recommendation of ${confidence.toFixed(2)}`
      : undefined;
}
