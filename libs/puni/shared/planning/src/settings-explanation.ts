import type { PuniPlanningSettingsRequest } from './contract';
import { planSettings, type PuniPlanSettings } from './plan-settings';

/**
 * Example resolver input behind `navigator settings explain plan --size risky --strictness light`.
 * The caller supplies the records checkout and commit. The resolver reads its committed default
 * policy and applies risky floors last. For a versioned pin, read each displayed member from
 * strictnessSettings, its shipped default from defaults, and its source from provenance at the
 * same dotted path. A missing optional default is displayed as unset. JSON Schema title and
 * $comment describe the unit and effect. A migration marker preserves the committed routing until a
 * level is selected explicitly. A discretionary round cap limits discovery. The dispatch budget
 * counts individual started attempts, including required checks and retries. Observed attempts
 * and comparable latency samples are separate inputs to a dry comparison.
 */
export const riskyLightExample = {
  definition: planSettings,
  strictness: 'light',
  size: 'risky',
} satisfies Omit<PuniPlanningSettingsRequest<PuniPlanSettings>, 'root' | 'commit'>;
