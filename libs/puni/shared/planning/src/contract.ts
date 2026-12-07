import type { PuniGit } from '@puni-monorepo/shared-ports';
import type {
  PuniSettingsDefinition,
  PuniSettingsOverlay,
  PuniWithAcceptance,
} from './settings-definition';

/** What a planning run was asked to use, and the commit it is pinned to. */
export interface PuniSettingsRequest<Values extends PuniWithAcceptance> {
  readonly definition: PuniSettingsDefinition<Values>;
  /** The records repository, whose settings file is read. */
  readonly root: string;
  /** The full hash of the records commit the run reads its settings file at. */
  readonly commit: string;
  /**
   * The input `settings`: the shipped `default` or `quick`, or the path of a settings file,
   * `nav/settings/<workflow>/<name>.json` (see `settingsDirectory`). `default` when not given.
   */
  readonly settings?: string | undefined;
  /** The input `set`: the JSON text of an object merged on top. */
  readonly set?: string | undefined;
}

/** The settings of one planning run, and where they came from. */
export interface PuniResolvedSettings<Values extends PuniWithAcceptance> {
  /** `default`, `quick`, or the path of the settings file. */
  readonly source: string;
  /** The commit the settings file was read at; `null` for shipped settings, which are in no commit. */
  readonly commit: string | null;
  /** The SHA-256, as lower-case hex, of the file's text, or of the shipped overlay's canonical JSON. */
  readonly digest: string;
  /** What `set` gave. */
  readonly overrides: PuniSettingsOverlay;
  readonly values: Values;
}

/**
 * Resolves the settings of the planning workflows. They are shared because both the workflows and
 * the navigator commands those call need them, and neither may import the other.
 */
export interface PuniPlanningSettings {
  /**
   * The workflow's defaults, under the settings file or the shipped settings, under `set`.
   *
   * A settings file can waive acceptance, since it is read only from a records commit. `set`
   * cannot, and under a waiver it cannot set anything else.
   *
   * @throws SettingsRefused when the request, or the settings it names, cannot be used.
   * @throws SettingsUnreadable when git cannot read the settings file.
   */
  resolve<Values extends PuniWithAcceptance>(
    request: PuniSettingsRequest<Values>,
  ): PuniResolvedSettings<Values>;
}

/** What the module needs from the graph. */
export interface PuniPlanningRequirements {
  readonly git: PuniGit;
}

/** What the module offers. */
export interface PuniPlanningExports {
  readonly planningSettings: PuniPlanningSettings;
}
