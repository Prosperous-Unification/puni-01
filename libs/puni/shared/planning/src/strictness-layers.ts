import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import type { PuniPlanningSettingsOverlay } from './settings-definition';
import { mergedSettings } from './merge-settings';
import { refuseSettings } from './settings-layer';
import {
  buildStrictnessDefaults,
  buildStrictnessSchema,
  strictnessSchema,
  unlimitedLimitPath,
} from './strictness-settings';

export type PuniSettingSource =
  'default' | 'preset' | 'compatibility' | 'override' | 'owner policy' | 'risk floor';

export interface PuniSettingsSnapshot<Settings> {
  readonly defaults: Settings;
  readonly strictnessSettings: Settings;
  readonly provenance: Readonly<Record<string, PuniSettingSource>>;
}

export function selectedStrictness(workflow: string, value: unknown) {
  const strictness = strictnessSchema(value);
  return strictness instanceof type.errors
    ? refuseSettings(workflow, `strictness ${strictness.summary}`)
    : strictness;
}

export function runtimeSettings(
  workflow: string,
  overrides: PuniPlanningSettingsOverlay,
  strictness?: string,
) {
  if ('schemaVersion' in overrides || 'migrationCompatibility' in overrides) {
    return refuseSettings(
      workflow,
      'schemaVersion and migrationCompatibility belong to a committed preset',
    );
  }
  const unlimited = unlimitedLimitPath(overrides);
  if (unlimited !== undefined)
    return refuseSettings(
      workflow,
      `${unlimited.join('.')} can be unlimited only in a committed migration`,
    );
  if (strictness === undefined) return overrides;
  if ('strictness' in overrides && strictness !== overrides['strictness']) {
    return refuseSettings(workflow, 'choose one strictness for the input and settings-override');
  }
  return { ...overrides, strictness };
}

interface Overlay {
  readonly source: PuniSettingSource;
  readonly values: PuniPlanningSettingsOverlay;
}

function settingMembers(values: PuniPlanningSettingsOverlay, prefix = ''): [string, unknown][] {
  return Object.entries(values).flatMap(([key, value]): [string, unknown][] => {
    const path = prefix + key;
    return isRecord(value) ? settingMembers(value, `${path}.`) : [[path, value]];
  });
}

/** A floor identifies exactly the members it changed, including the removal of inactive review bars. */
export function afterSettingsFloor<Settings extends PuniPlanningSettingsOverlay>(
  snapshot: PuniSettingsSnapshot<Settings>,
  effective: Settings,
  source: PuniSettingSource,
): PuniSettingsSnapshot<Settings> {
  const before = new Map(settingMembers(snapshot.strictnessSettings));
  const provenance = Object.fromEntries(
    settingMembers(effective).map(([path, value]) => [
      path,
      value === before.get(path) ? (snapshot.provenance[path] ?? source) : source,
    ]),
  );
  return { ...snapshot, strictnessSettings: effective, provenance };
}

export function settingsSnapshot<Settings extends PuniPlanningSettingsOverlay>(
  workflow: string,
  schema: (settings: unknown) => Settings | type.errors,
  defaults: Settings,
  overlays: readonly Overlay[],
): PuniSettingsSnapshot<Settings> {
  const sources = new Map<string, PuniSettingSource>();
  for (const [path] of settingMembers(defaults)) sources.set(path, 'default');
  let merged: PuniPlanningSettingsOverlay = defaults;
  for (const layer of overlays) {
    for (const [path] of settingMembers(layer.values)) sources.set(path, layer.source);
    merged = mergedSettings(merged, layer.values);
  }
  const strictnessSettings = schema(merged);
  if (strictnessSettings instanceof type.errors)
    return refuseSettings(workflow, strictnessSettings.summary);
  return { defaults, strictnessSettings, provenance: Object.fromEntries(sources) };
}

export function buildSettingsSnapshot(
  preset: PuniPlanningSettingsOverlay,
  overrides: PuniPlanningSettingsOverlay,
) {
  const workflow = 'build';
  const level = selectedStrictness(workflow, preset['strictness'] ?? 'standard');
  const committed = { source: 'preset', values: preset } as const;
  const pinned = settingsSnapshot(workflow, buildStrictnessSchema, buildStrictnessDefaults(level), [
    committed,
  ]);
  if (Object.keys(overrides).length === 0) return pinned;
  const selected = selectedStrictness(workflow, overrides['strictness'] ?? level);
  return settingsSnapshot(workflow, buildStrictnessSchema, buildStrictnessDefaults(selected), [
    committed,
    { source: 'override', values: overrides },
  ]);
}
