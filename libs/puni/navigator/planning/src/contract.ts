import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniPlanningLook,
  PuniPlanningLookInput,
  PuniPlanningPin,
  PuniPlanningPinInput,
  PuniPlanningSettingsResolver,
  PuniPlanSettings,
} from '@puni-monorepo/shared-planning';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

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
  readonly navigatorPlanningServices: PuniServiceTable<PuniPlanningWorkflowOperations>;
}
