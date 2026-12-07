import { planningSettingsDirectory } from '@puni-monorepo/shared-checkout';
import type { type as arktype } from 'arktype';

export type PuniPlanningSettingsOverlay = Readonly<Record<string, unknown>>;

export interface PuniAcceptanceSettings {
  readonly acceptance: 'owner' | 'waived';
  readonly autonomy?: { readonly mode: 'owner' | 'delegate' } | undefined;
}

/** Settings that hand anything away count only from a committed file on the records remote's default branch, nothing on top. */
export function handedAway({ acceptance, autonomy }: PuniAcceptanceSettings): readonly string[] {
  return [
    ...(acceptance === 'waived' ? ['waive acceptance'] : []),
    ...(autonomy?.mode === 'delegate' ? ["delegate the owner's decisions"] : []),
  ];
}

export interface PuniPlanningSettingsDefinition<Values extends PuniAcceptanceSettings> {
  readonly workflow: string;
  readonly schema: (values: unknown) => Values | arktype.errors;
  /** The only home of the workflow's defaults. */
  readonly defaults: Values;
  readonly quick: PuniPlanningSettingsOverlay;
  readonly judgeSettings: (values: Values) => readonly string[];
}

export const acceptanceModeSchemaText = "'owner' | 'waived'";

export function judgeOrder(
  [low, lowValue]: readonly [string, number],
  [high, highValue]: readonly [string, number],
): readonly string[] {
  return lowValue <= highValue
    ? []
    : [`${low} is ${String(lowValue)}, above ${high}, which is ${String(highValue)}`];
}

export function settingsDirectory(workflow: string): string {
  return `${planningSettingsDirectory}/${workflow}/`;
}
