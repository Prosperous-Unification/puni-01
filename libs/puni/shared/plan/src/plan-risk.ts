import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';

/** From this impact a point is risky unless it recommends an option at least {@link riskyBelow} likely. */
export const riskyFrom = 8;

export const riskyBelow = 0.7;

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
