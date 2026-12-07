import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniPlanningSettingsResolver,
  PuniPlanSettings,
  PuniResolvedPlanningSettings,
  PuniAcceptanceSettings,
} from '@puni-monorepo/shared-planning';
import type { PuniService } from '@puni-monorepo/shared-service';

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

/** The two repositories a run works for. */
export interface PuniPlanningRunRepositories {
  readonly state: PuniRunRepository;
  readonly records: PuniRunRepository & {
    /** The one place its remote is fetched from and pushed to, as `PuniGitRemoteDestinations` names it. */
    readonly destination: string;
  };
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

/** The checkout as it is now. */
export interface PuniPlanningLook {
  /** The full hash of the commit checked out. */
  readonly head: string;
  readonly tree: string;
  /** The paths that were cited and at which the commit, or the records remote, has no file. */
  readonly missing: readonly string[];
}

/** What the services of planning runs take and answer. Only workflows call them; none is a command. */
export interface PuniPlanningWorkflowOperations {
  readonly 'navigator planning pin plan': {
    readonly input: PuniPlanningPinInput;
    readonly output: PuniPlanningPin<PuniPlanSettings>;
  };
  readonly 'navigator planning look': {
    readonly input: PuniPlanningLookInput;
    readonly output: PuniPlanningLook;
  };
}

/** The services of planning runs, by path. */
export type PuniPlanningRunServices = {
  readonly [Path in keyof PuniPlanningWorkflowOperations]: PuniService<
    PuniPlanningWorkflowOperations[Path]['input'],
    PuniPlanningWorkflowOperations[Path]['output']
  >;
};

/** Git's view of a checkout. Every method throws `PuniCheckoutStateUnreadable` when it has none. */
export interface PuniCheckoutStateResource {
  /** The commit checked out at `root`, and the digest of its working tree. */
  read(root: string): { readonly head: string; readonly tree: string };
  /** The paths of the regular files of `commit`. */
  filesOf(root: string, commit: string): ReadonlySet<string>;
  /** The main checkout of the repository that `root` is a worktree of. */
  mainCheckout(root: string): string;
  /** The one place `remote` is fetched from and pushed to. */
  destination(root: string, remote: string): string;
  /** The URLs `remote` is configured with, as they are written, before git rewrites any. */
  configuredUrls(root: string, remote: string): readonly string[];
  /** The blob of the regular file at `path` of `commit`, or none where it has no such file. */
  blobAt(root: string, commit: string, path: string): string | undefined;
  /** The default branch `remote` has now, and its tip, fetched. */
  defaultTip(root: string, remote: string): { readonly branch: string; readonly commit: string };
}

/** What the module needs from its host, beside what {@link PuniCheckoutStateResource} is made of. */
export interface PuniPlanningRunRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly planningSettings: PuniPlanningSettingsResolver;
}

/** What the module exports. */
export interface PuniPlanningRunExports {
  readonly navigatorPlanningServices: PuniPlanningRunServices;
}
