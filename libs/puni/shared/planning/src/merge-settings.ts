import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniSettingsOverlay } from './settings-definition';

/** `base` with `overlay` on top: objects merge, and arrays and single values replace. */
export function mergeSettings(base: object, overlay: PuniSettingsOverlay): PuniSettingsOverlay {
  const merged = new Map<string, unknown>(Object.entries(base));
  for (const [key, value] of Object.entries(overlay)) {
    const under = merged.get(key);
    merged.set(key, isRecord(under) && isRecord(value) ? mergeSettings(under, value) : value);
  }
  return Object.fromEntries(merged);
}
