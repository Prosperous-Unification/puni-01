import { riskReasonOf } from '@puni-monorepo/shared-plan';
import { needsOwner, type PuniWorkflowPoint, planConfidence } from '@puni-monorepo/shared-points';

export type PuniPlanSize = 'small' | 'normal' | 'risky';

export const planSizes: Readonly<
  Record<
    PuniPlanSize,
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

export const wantedConfidence = 0.8;

export interface PuniPlanSizeSettings {
  readonly ask?:
    | {
        readonly confidence?: number | undefined;
        readonly rounds?: Partial<Record<PuniPlanSize, number>> | undefined;
      }
    | undefined;
  readonly stress: { readonly bySize?: Partial<Record<PuniPlanSize, boolean>> | undefined };
}

export const askRoundsOf = (size: PuniPlanSize, settings: PuniPlanSizeSettings): number =>
  settings.ask?.rounds?.[size] ?? planSizes[size].askRounds;

export const stressOf = (size: PuniPlanSize, settings: PuniPlanSizeSettings): boolean =>
  settings.stress.bySize?.[size] ?? planSizes[size].stress;

export function proposeSize(points: readonly PuniWorkflowPoint[], ownerAt: number): PuniPlanSize {
  if (points.some((point) => riskReasonOf(point) !== undefined)) return 'risky';
  return points.every(({ impact = 0 }) => impact < ownerAt) ? 'small' : 'normal';
}

export function sizeOf(
  points: readonly PuniWorkflowPoint[],
  ownerAt: number,
  chosen: PuniPlanSize | undefined,
): PuniPlanSize {
  const proposed = proposeSize(points, ownerAt);
  return proposed === 'risky' ? proposed : (chosen ?? proposed);
}

export function asksAgain(
  points: readonly PuniWorkflowPoint[],
  asked: number,
  size: PuniPlanSize,
  settings: PuniPlanSizeSettings,
): boolean {
  return (
    points.some(needsOwner) &&
    asked < askRoundsOf(size, settings) &&
    planConfidence(points) < (settings.ask?.confidence ?? wantedConfidence)
  );
}
