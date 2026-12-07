import { riskOf } from '@puni-monorepo/shared-plan';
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

/** The plan confidence at which the owner is asked no more rounds, where the settings name none. */
export const wantedConfidence = 0.8;

/** What the settings of a run may change of {@link sizes} and {@link wantedConfidence}. */
export interface SizeSettings {
  readonly ask?:
    | {
        readonly confidence?: number | undefined;
        readonly rounds?: Partial<Record<PlanSize, number>> | undefined;
      }
    | undefined;
  readonly stress: { readonly bySize?: Partial<Record<PlanSize, boolean>> | undefined };
}

/** How many rounds the owner of a plan of `size` is asked in, under `settings`. */
export const askRoundsOf = (size: PlanSize, settings: SizeSettings): number =>
  settings.ask?.rounds?.[size] ?? sizes[size].askRounds;

/** Whether a plan of `size` is stress-tested, under `settings`. */
export const stressOf = (size: PlanSize, settings: SizeSettings): boolean =>
  settings.stress.bySize?.[size] ?? sizes[size].stress;

/** The size puni proposes: `risky` as `riskOf` says, `small` when every point is under `ownerAt`, the impact from which the owner settles a point, else `normal`. */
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

/**
 * Whether the owner is asked another round, under `settings`: a point waits for them, rounds are
 * left (see {@link askRoundsOf}) and the plan confidence is under `ask.confidence`, else
 * {@link wantedConfidence}.
 */
export function asksAgain(
  points: readonly Point[],
  asked: number,
  size: PlanSize,
  settings: SizeSettings,
): boolean {
  return (
    points.some(needsOwner) &&
    asked < askRoundsOf(size, settings) &&
    planConfidence(points) < (settings.ask?.confidence ?? wantedConfidence)
  );
}
