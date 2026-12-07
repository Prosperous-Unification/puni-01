import { planningSettingsDirectory } from '@puni-monorepo/shared-checkout';
import type { type as arktype } from 'arktype';

/** A JSON object laid over a workflow's settings. */
export type PuniPlanningSettingsOverlay = Readonly<Record<string, unknown>>;

/** Who accepts what a planning workflow made: its owner, or nobody when the owner waived that. */
export interface PuniAcceptanceSettings {
  readonly acceptance: 'owner' | 'waived';
  /** Who settles what only the owner would: the owner, or, under `delegate`, the run's agents. */
  readonly autonomy?: { readonly mode: 'owner' | 'delegate' } | undefined;
}

/**
 * What `values` hand away that is the owner's: waiving acceptance, or delegating the owner's
 * decisions. Settings that hand anything away count only from a committed settings file, on the
 * default branch of the records remote, with nothing set on top.
 */
export function handedAway({ acceptance, autonomy }: PuniAcceptanceSettings): readonly string[] {
  return [
    ...(acceptance === 'waived' ? ['waive acceptance'] : []),
    ...(autonomy?.mode === 'delegate' ? ["delegate the owner's decisions"] : []),
  ];
}

/** The settings of one planning workflow. */
export interface PuniPlanningSettingsDefinition<Values extends PuniAcceptanceSettings> {
  /** The workflow's name, and its directory of settings files: see {@link settingsDirectory}. */
  readonly workflow: string;
  readonly schema: (values: unknown) => Values | arktype.errors;
  /** The only home of the workflow's defaults. */
  readonly defaults: Values;
  /** What the shipped `quick` settings change in the defaults. */
  readonly quick: PuniPlanningSettingsOverlay;
  /** What is wrong between fields of `values` that pass the schema. */
  readonly judgeSettings: (values: Values) => readonly string[];
}

/** Schema text for an impact: the scale is 1 to 10 everywhere. */
export const impactSchemaText = '1 <= number.integer <= 10';

/** Schema text for a share or a probability. */
export const shareSchemaText = '0 <= number <= 1';

/** Schema text for a count that cannot be 0. */
export const countFromOneSchemaText = 'number.integer >= 1';

/** Schema text of {@link PuniAcceptanceSettings}. */
export const withAcceptanceSchemaText = "'owner' | 'waived'";

/** The problem, if any, that the setting `low` is above the setting `high`. */
export function judgeOrder(
  [low, lowValue]: readonly [string, number],
  [high, highValue]: readonly [string, number],
): readonly string[] {
  return lowValue <= highValue
    ? []
    : [`${low} is ${String(lowValue)}, above ${high}, which is ${String(highValue)}`];
}

/**
 * Where the settings files of `workflow` lie in the records repository, ending in `/`: each is
 * `<name>.json` there, read as the records repository's commit has it.
 */
export function settingsDirectory(workflow: string): string {
  return `${planningSettingsDirectory}/${workflow}/`;
}
