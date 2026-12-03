import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type {
  InspectSettings,
  IntentSettings,
  PlanningSettings,
  PlanSettings,
  ResolvedSettings,
  WithAcceptance,
} from '@puni-monorepo/shared-planning';
import type { Service } from '@puni-monorepo/shared-service';

/** One repository a run works for. */
export interface RunRepository {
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
export interface RunRepositories {
  readonly state: RunRepository;
  readonly records: RunRepository & {
    /** The one place its remote is fetched from and pushed to, as `GitRemoteDestinations` names it. */
    readonly destination: string;
  };
}

/** What a planning run asks to be pinned: its settings, as `SettingsRequest` takes them. */
export interface PinInput {
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
}

/** What a planning run is pinned to when it starts. */
export interface Pinned<Settings extends WithAcceptance> {
  /** The full hash of the system-state commit it reads. */
  readonly commit: string;
  /** The digest of the working tree. */
  readonly tree: string;
  readonly repositories: RunRepositories;
  readonly settings: ResolvedSettings<Settings>;
}

/** Something a fact cites. Only files and records can be looked up. */
export interface CitedSource {
  readonly kind: 'file' | 'record' | 'command' | 'url';
  readonly at: string;
}

/** What a run looks at before it takes a reply or files anything. */
export interface LookInput {
  /** What the run was pinned to; where it stands must still be that. */
  readonly repositories: RunRepositories;
  /** The commit whose files can be cited. */
  readonly commit: string;
  /** Whether to ask the remotes for their default branches too. */
  readonly branches?: boolean | undefined;
  readonly sources?: readonly CitedSource[] | undefined;
}

/** The checkout as it is now. */
export interface Look {
  /** The full hash of the commit checked out. */
  readonly head: string;
  readonly tree: string;
  /** The paths that were cited and at which the commit has no file, or the records checkout no record. */
  readonly missing: readonly string[];
}

/** What the services of planning runs take and answer. Only workflows call them; none is a command. */
export interface PlanningRunOperations {
  readonly 'navigator planning pin inspect': {
    readonly input: PinInput;
    readonly output: Pinned<InspectSettings>;
  };
  readonly 'navigator planning pin intent': {
    readonly input: PinInput;
    readonly output: Pinned<IntentSettings>;
  };
  readonly 'navigator planning pin plan': {
    readonly input: PinInput;
    readonly output: Pinned<PlanSettings>;
  };
  readonly 'navigator planning look': { readonly input: LookInput; readonly output: Look };
}

/** The services of planning runs, by path. */
export type PlanningRunServices = {
  readonly [Path in keyof PlanningRunOperations]: Service<
    PlanningRunOperations[Path]['input'],
    PlanningRunOperations[Path]['output']
  >;
};

/** Git's view of a checkout. Every method throws `CheckoutStateUnreadable` when it has none. */
export interface CheckoutState {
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
  /** Whether the default branch `remote` has now, fetched, holds `commit`. */
  isOnDefaultBranch(root: string, remote: string, commit: string): boolean;
  /** The default branch `remote` has now. */
  defaultBranch(root: string, remote: string): string;
}

/** What the module needs from its host, beside what {@link CheckoutState} is made of. */
export interface PlanningRunRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly planningSettings: PlanningSettings;
}

/** What the module exports. */
export interface PlanningRunExports {
  readonly navigatorPlanningServices: PlanningRunServices;
}
