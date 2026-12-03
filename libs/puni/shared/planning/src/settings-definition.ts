import type { type as arktype } from 'arktype';

/** A JSON object laid over a workflow's settings. */
export type SettingsOverlay = Readonly<Record<string, unknown>>;

/** Who accepts what a planning workflow made: its owner, or nobody when the owner waived that. */
export interface WithAcceptance {
  readonly acceptance: 'owner' | 'waived';
}

/** The settings of one planning workflow. */
export interface SettingsDefinition<Values extends WithAcceptance> {
  /** The workflow's name, and its directory under `puni-planning/`. */
  readonly workflow: string;
  readonly schema: (values: unknown) => Values | arktype.errors;
  /** The only home of the workflow's defaults. */
  readonly defaults: Values;
  /** What the shipped `quick` settings change in the defaults. */
  readonly quick: SettingsOverlay;
  /** What is wrong between fields of `values` that pass the schema. */
  readonly judgeSettings: (values: Values) => readonly string[];
}

/** Schema text for an impact: the scale is 1 to 10 everywhere. */
export const impact = '1 <= number.integer <= 10';

/** Schema text for a share or a probability. */
export const share = '0 <= number <= 1';

/** Schema text for a count that cannot be 0. */
export const count = 'number.integer >= 1';

/** Schema text of {@link WithAcceptance}. */
export const acceptance = "'owner' | 'waived'";

/** The problem, if any, that the setting `low` is above the setting `high`. */
export function judgeOrder(
  [low, lowValue]: readonly [string, number],
  [high, highValue]: readonly [string, number],
): readonly string[] {
  return lowValue <= highValue
    ? []
    : [`${low} is ${String(lowValue)}, above ${high}, which is ${String(highValue)}`];
}
