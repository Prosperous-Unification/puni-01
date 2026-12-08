import { riskReasonOf } from '@puni-monorepo/shared-plan';
import {
  needsOwner,
  type PuniPercent,
  type PuniWorkflowPoint,
  planConfidence,
} from '@puni-monorepo/shared-points';

export type PuniPlanSize = 'small' | 'normal' | 'risky';

export const planSizes: Readonly<
  Record<
    PuniPlanSize,
    {
      readonly askRounds: number;
      readonly draftsFullDesign: boolean;
      readonly isStressTested: boolean;
      readonly approvesDesign: boolean;
    }
  >
> = {
  small: { askRounds: 1, draftsFullDesign: false, isStressTested: false, approvesDesign: false },
  normal: { askRounds: 3, draftsFullDesign: true, isStressTested: true, approvesDesign: false },
  risky: { askRounds: 3, draftsFullDesign: true, isStressTested: true, approvesDesign: true },
};

export const wantedConfidence: PuniPercent = 80;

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

export const isStressTested = (size: PuniPlanSize, settings: PuniPlanSizeSettings): boolean =>
  settings.stress.bySize?.[size] ?? planSizes[size].isStressTested;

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
