import type { PuniGit } from '@puni-monorepo/shared-ports';
import type {
  PuniPlanningSettingsDefinition,
  PuniPlanningSettingsOverlay,
  PuniAcceptanceSettings,
} from './settings-definition';

/** What a planning run was asked to use, and the commit it is pinned to. */
export interface PuniPlanningSettingsRequest<Values extends PuniAcceptanceSettings> {
  readonly definition: PuniPlanningSettingsDefinition<Values>;
  /** The records repository, whose settings file is read. */
  readonly root: string;
  /** The full hash of the records commit the run reads its settings file at. */
  readonly commit: string;
  /**
   * The input `settings-preset`: the shipped `default` or `quick`, or the path of a settings file,
   * `nav/settings/<workflow>/<name>.json` (see `settingsDirectory`). `default` when not given.
   */
  readonly settings?: string | undefined;
  /** The input `settings-override`: the JSON text of an object merged on top. */
  readonly set?: string | undefined;
}

/** The settings of one planning run, and where they came from. */
export interface PuniResolvedPlanningSettings<Values extends PuniAcceptanceSettings> {
  /** `default`, `quick`, or the path of the settings file. */
  readonly source: string;
  /** The commit the settings file was read at; `null` for shipped settings, which are in no commit. */
  readonly commit: string | null;
  /** The SHA-256, as lower-case hex, of the file's text, or of the shipped overlay's canonical JSON. */
  readonly digest: string;
  /** What `settings-override` gave. */
  readonly overrides: PuniPlanningSettingsOverlay;
  readonly values: Values;
}

/**
 * Resolves the settings of the planning workflows. They are shared because both the workflows and
 * the navigator commands those call need them, and neither may import the other.
 */
export interface PuniPlanningSettingsResolver {
  /**
   * The workflow's defaults, under the settings file or the shipped settings, under `settings-override`.
   *
   * A settings file can waive acceptance, since it is read only from a records commit. `settings-override`
   * cannot, and under a waiver it cannot set anything else.
   *
   * @throws PuniPlanningSettingsRefused when the request, or the settings it names, cannot be used.
   * @throws PuniPlanningSettingsUnreadable when git cannot read the settings file.
   */
  resolve<Values extends PuniAcceptanceSettings>(
    request: PuniPlanningSettingsRequest<Values>,
  ): PuniResolvedPlanningSettings<Values>;
}

/** What the module needs from the graph. */
export interface PuniPlanningRequirements {
  readonly git: PuniGit;
}

/** What the module offers. */
export interface PuniPlanningExports {
  readonly planningSettings: PuniPlanningSettingsResolver;
}
