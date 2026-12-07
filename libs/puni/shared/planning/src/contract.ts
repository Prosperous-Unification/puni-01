import type { PuniGit } from '@puni-monorepo/shared-ports';
import type {
  PuniPlanningSettingsDefinition,
  PuniPlanningSettingsOverlay,
  PuniAcceptanceSettings,
} from './settings-definition';

export interface PuniPlanningSettingsRequest<Values extends PuniAcceptanceSettings> {
  readonly definition: PuniPlanningSettingsDefinition<Values>;
  readonly root: string;
  readonly commit: string;
  /** `default`, `quick`, or a file `nav/settings/<workflow>/<name>.json`; `default` when not given. */
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
}

export interface PuniResolvedPlanningSettings<Values extends PuniAcceptanceSettings> {
  readonly source: string;
  readonly commit: string | null;
  /** SHA-256 as lower-case hex of the file's text, or of the shipped overlay's canonical JSON. */
  readonly digest: string;
  readonly overrides: PuniPlanningSettingsOverlay;
  readonly values: Values;
}

/** Shared because the workflows and the navigator commands they call both need it, and neither may import the other. */
export interface PuniPlanningSettingsResolver {
  /** A settings file may waive acceptance, read only from a records commit; `settings-override` never can. */
  resolve<Values extends PuniAcceptanceSettings>(
    request: PuniPlanningSettingsRequest<Values>,
  ): PuniResolvedPlanningSettings<Values>;
}

export interface PuniPlanningRequirements {
  readonly git: PuniGit;
}

export interface PuniPlanningExports {
  readonly planningSettings: PuniPlanningSettingsResolver;
}
