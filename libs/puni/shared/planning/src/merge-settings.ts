import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniPlanningSettingsOverlay } from './settings-definition';

/** Objects merge; arrays and single values replace. */
export function mergedSettings(
  base: object,
  overlay: PuniPlanningSettingsOverlay,
): PuniPlanningSettingsOverlay {
  const merged = new Map<string, unknown>(Object.entries(base));
  for (const [key, value] of Object.entries(overlay)) {
    const under = merged.get(key);
    merged.set(key, isRecord(under) && isRecord(value) ? mergedSettings(under, value) : value);
  }
  return Object.fromEntries(merged);
}
