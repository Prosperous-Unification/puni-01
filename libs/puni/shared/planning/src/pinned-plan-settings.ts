import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { PuniPlanningSettingsRefused } from './failures';
import { planSettingsSnapshot } from './plan-strictness';
import { isCommittedSettingsFile, settingsObject } from './settings-layer';
import { runtimeSettings } from './strictness-layers';

const pinned = type({
  '+': 'reject',
  source: 'string',
  commit: 'string | null',
  digest: 'string',
  overrides: { '[string]': 'unknown' },
  presetText: 'string',
  'size?': "'small' | 'normal' | 'risky'",
  defaults: 'unknown',
  provenance: 'unknown',
  strictnessSettings: 'unknown',
  values: 'unknown',
});

/** Reconstruct the entire versioned pin from its recorded inputs. A historical preset without
 * owner.sourceMergeGrant retains its original values, defaults and provenance. Reconstruction
 * reads the grant from the pinned default preset and omits it when the owner reserves merge.
 */
export function pinnedPlanSettings(stored: unknown) {
  const read = pinned(stored);
  if (read instanceof type.errors) return { problem: read.summary };
  const { source, commit, presetText, digest, overrides, size } = read;
  if (
    !(commit === null && (source === 'default' || source === 'quick')) &&
    !isCommittedSettingsFile('plan', source, commit)
  ) {
    return { problem: 'strictness settings must identify their shipped or committed plan preset' };
  }
  if (sha256(presetText) !== digest)
    return { problem: 'the preset text differs from its pinned digest' };
  try {
    const preset = settingsObject('plan', source, presetText);
    const inputs = runtimeSettings('plan', overrides);
    const snapshot = planSettingsSnapshot(read, preset, inputs, size);
    const settings = { source, commit, digest, overrides, ...snapshot };
    return canonicalJson(settings) === canonicalJson(read)
      ? { settings }
      : {
          problem:
            'the strictness settings, defaults, provenance or workflow values differ from the pinned policy',
        };
  } catch (error) {
    if (error instanceof PuniPlanningSettingsRefused) return { problem: error.message };
    throw error;
  }
}
