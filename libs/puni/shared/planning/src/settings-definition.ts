import { planningSettingsDirectory } from '@puni-monorepo/shared-checkout';
import type { type as arktype } from 'arktype';

/** The closing publish step bounds its retry loop by this many remote moves. */
export const publishRetriesLimit = 50;

export type PuniPlanningSettingsOverlay = Readonly<Record<string, unknown>>;

export interface PuniAcceptanceSettings {
  readonly acceptance: 'owner' | 'waived';
  readonly autonomy?: { readonly mode: 'owner' | 'delegate' } | undefined;
}

/** Unversioned AFK settings require an unmodified committed policy while either grant remains active. */
export function handedAway({ acceptance, autonomy }: PuniAcceptanceSettings): readonly string[] {
  return [
    ...(acceptance === 'waived' ? ['waive acceptance'] : []),
    ...(autonomy?.mode === 'delegate' ? ["delegate the owner's decisions"] : []),
  ];
}

/**
 * The unversioned definition also reads the workflow values in historical plans. Version 2
 * uses the schemas in strictness-settings.ts for the expanded fields. Each member's JSON Schema
 * title gives its unit and its $comment describes the effect on work or approvals. Impact
 * measures consequence severity. Point confidence measures support for the winning option.
 * The interview uses aggregate plan confidence. For example,
 * a committed build preset of `{"schemaVersion":2,"strictness":"light"}` inherits the light
 * worker and discovery limits. The pinned provenance identifies the source of each member.
 * Resolve the selected level, the pinned records preset and runtime requests in that order.
 * Owner restrictions and risky-plan floors apply last. Only a committed policy can grant a
 * waiver or delegation. A committed plan/default.json can delegate routine decisions at the
 * standard level. Selecting strict reserves substantive decisions and final acceptance for the
 * owner. A raw override may shorten an explicit call or time limit for asking the owner again.
 * Raising that limit requires a change to the committed preset. Selecting a level on a migrated
 * preset activates its finite dispatch limits. An earlier committed budget stop still applies.
 * A versioned pin keeps the preset text and digest so startup can check the effective values
 * and their sources even after the records branch moves.
 * Only the committed version-2 plan/default.json may set owner.sourceMergeGrant. Its repository,
 * target and scope identify eligible routine source delivery and ownerDecisionRef cites the
 * instruction in the pinned records tree as a Markdown path with a section anchor.
 * Setting owner.mergeReservation to `"owner"` withholds the grant from the effective settings
 * and reserves the checked PR for the owner. Final draft acceptance remains a separate decision.
 * Without nav/settings/plan/default.json the shipped policy requires owner acceptance.
 */
export interface PuniPlanningSettingsDefinition<Values extends PuniAcceptanceSettings> {
  readonly workflow: string;
  readonly schema: (values: unknown) => Values | arktype.errors;
  /** Complete values for an unversioned preset. */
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
