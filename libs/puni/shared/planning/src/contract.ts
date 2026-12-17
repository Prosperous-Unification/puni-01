import type { PuniSettingsExplanation, PuniSettingsExplanationOptions } from './settings-report';
import type { PuniPlanningSize } from './plan-strictness';
import type { PuniSettingsSnapshot } from './strictness-layers';
import type {
  PuniStrictness,
  PuniBuildStrictnessSettings,
  PuniPlanStrictnessSettings,
} from './strictness-settings';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import type {
  PuniPlanningSettingsDefinition,
  PuniPlanningSettingsOverlay,
  PuniAcceptanceSettings,
} from './settings-definition';

interface WorkflowSettingsRequest {
  readonly strictness?: PuniStrictness | undefined;
  readonly root: string;
  readonly commit: string;
  /** `default`, `quick`, or a file `nav/settings/<workflow>/<name>.json`; `default` when not given. */
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
}

/** The size applies the plan risk floor after the requested level and committed preset are resolved. */
export interface PuniPlanningSettingsRequest<
  Values extends PuniAcceptanceSettings,
> extends WorkflowSettingsRequest {
  readonly definition: PuniPlanningSettingsDefinition<Values>;
  readonly size?: PuniPlanningSize | undefined;
}

interface PinnedSettings {
  readonly source: string;
  readonly commit: string | null;
  /** SHA-256 as lower-case hex of the file's text, or of the shipped overlay's canonical JSON. */
  readonly digest: string;
  readonly overrides: PuniPlanningSettingsOverlay;
}

/** Versioned pins keep the effective strictness and its provenance alongside the workflow values used for replay. */
export interface PuniResolvedPlanningSettings<Values extends PuniAcceptanceSettings>
  extends PinnedSettings, Partial<PuniSettingsSnapshot<PuniPlanStrictnessSettings>> {
  readonly presetText?: string;
  readonly size?: PuniPlanningSize;
  readonly values: Values;
}

/** Resolves settings for both workflow entry points and Navigator using the records commit selected for the run. */
export interface PuniPlanningSettingsResolver {
  resolveBuild(
    request: WorkflowSettingsRequest,
  ): PinnedSettings & PuniSettingsSnapshot<PuniBuildStrictnessSettings>;
  /** A settings file may waive acceptance, read only from a records commit; `settings-override` never can. */
  resolve<Values extends PuniAcceptanceSettings>(
    request: PuniPlanningSettingsRequest<Values>,
  ): PuniResolvedPlanningSettings<Values>;
}

export interface PuniPlanningRequirements {
  readonly git: PuniGit;
}

export type PuniSettingsAtRefInput = Omit<
  PuniSettingsExplanationOptions,
  'workflow' | 'root' | 'commit' | 'settings' | 'legacyPreset'
> & { readonly target: string; readonly ref: string; readonly preset?: string | undefined };

/** Reads explanations against a revision of the registered records checkout. */
export interface PuniSettingsExplanationExports {
  readonly settingsAtRef: (cwd: string, input: PuniSettingsAtRefInput) => PuniSettingsExplanation;
}
