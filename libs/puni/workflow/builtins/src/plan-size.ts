import { needsOwner, type Point, planConfidence } from '@puni-monorepo/shared-points';

/** How much care a plan takes: see {@link sizes}. */
export type PlanSize = 'small' | 'normal' | 'risky';

/**
 * What each size of plan does differently: how many rounds its owner is asked in, whether its
 * design needs a requirement and a component (else one line will do), whether one stress review
 * looks at its draft, and whether its owner approves the design before tasks are drafted and again
 * whenever the design changes.
 */
export const sizes: Readonly<
  Record<
    PlanSize,
    {
      readonly askRounds: number;
      readonly fullDesign: boolean;
      readonly stress: boolean;
      readonly approveDesign: boolean;
    }
  >
> = {
  small: { askRounds: 1, fullDesign: false, stress: false, approveDesign: false },
  normal: { askRounds: 3, fullDesign: true, stress: true, approveDesign: false },
  risky: { askRounds: 3, fullDesign: true, stress: true, approveDesign: true },
};

/** The plan confidence at which the owner is asked no more rounds. */
export const wantedConfidence = 0.8;

/** A point of this impact or more makes a plan risky unless it recommends an option at least {@link riskyBelow} likely. */
export const riskyFrom = 8;

/** See {@link riskyFrom}. */
export const riskyBelow = 0.7;

/**
 * Why `point` makes its plan risky, or `undefined`: the option it recommends or the one chosen
 * cannot be undone, or it is of impact {@link riskyFrom} or more with no recommendation or one
 * under {@link riskyBelow}.
 */
export function riskOf(point: Point): string | undefined {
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

/** The size puni proposes: `risky` as {@link riskOf} says, `small` when every point is under `ownerAt`, the impact from which the owner settles a point, else `normal`. */
export function proposeSize(points: readonly Point[], ownerAt: number): PlanSize {
  if (points.some((point) => riskOf(point) !== undefined)) return 'risky';
  return points.every(({ impact = 0 }) => impact < ownerAt) ? 'small' : 'normal';
}

/** The size a plan has: `risky` whenever puni proposes it, whatever the owner set; else the owner's `chosen`, else puni's. */
export function sizeOf(
  points: readonly Point[],
  ownerAt: number,
  chosen: PlanSize | undefined,
): PlanSize {
  const proposed = proposeSize(points, ownerAt);
  return proposed === 'risky' ? proposed : (chosen ?? proposed);
}

/** Whether the owner is asked another round: a point waits for them, rounds are left and the plan confidence is under {@link wantedConfidence}. */
export function asksAgain(points: readonly Point[], asked: number, size: PlanSize): boolean {
  return (
    points.some(needsOwner) &&
    asked < sizes[size].askRounds &&
    planConfidence(points) < wantedConfidence
  );
}
