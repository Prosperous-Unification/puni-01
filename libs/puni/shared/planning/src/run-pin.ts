import type { PuniRecordsRepository } from '@puni-monorepo/shared-records';
import type { PuniResolvedPlanningSettings } from './contract';
import type { PuniAcceptanceSettings } from './settings-definition';

/** One repository a run works for. */
export interface PuniRunRepository {
  /** The absolute directory of its checkout: of a system-state worktree, the main checkout. */
  readonly root: string;
  /** The name of its configured remote. */
  readonly remote: string;
  /** The URL `puni.json` gives it. */
  readonly url: string;
  /** The default branch of that remote. */
  readonly branch: string;
}

/** The two repositories a run works for, which it is pinned to when it starts. */
export interface PuniPlanningRunRepositories {
  readonly state: PuniRunRepository;
  readonly records: PuniRecordsRepository & { readonly url: string };
}

/** What a planning run asks to be pinned: its settings, as `PuniPlanningSettingsRequest` takes them. */
export interface PuniPlanningPinInput {
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
}

/** What a planning run is pinned to when it starts. */
export interface PuniPlanningPin<Settings extends PuniAcceptanceSettings> {
  /** The full hash of the system-state commit it reads. */
  readonly commit: string;
  /** The digest of the working tree. */
  readonly tree: string;
  readonly repositories: PuniPlanningRunRepositories;
  readonly settings: PuniResolvedPlanningSettings<Settings>;
}

/** Something a fact cites. Only files and records can be looked up. */
export interface PuniCitedSource {
  readonly kind: 'file' | 'record' | 'command' | 'url';
  readonly at: string;
}

/** What a run looks at before it takes a reply or files anything. */
export interface PuniPlanningLookInput {
  /** What the run was pinned to; where it stands must still be that. */
  readonly repositories: PuniPlanningRunRepositories;
  /** The commit whose files can be cited. */
  readonly commit: string;
  /** Whether to ask the remotes for their default branches too. */
  readonly branches?: boolean | undefined;
  readonly sources?: readonly PuniCitedSource[] | undefined;
}

/** The checkout as a run finds it, once its repositories are those it is pinned to. */
export interface PuniPlanningLook {
  /** The full hash of the commit checked out. */
  readonly head: string;
  readonly tree: string;
  /** The paths that were cited and at which the commit, or the records remote, has no file. */
  readonly missing: readonly string[];
}
