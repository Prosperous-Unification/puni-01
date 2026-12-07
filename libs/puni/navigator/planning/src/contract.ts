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

/** Every method throws `PuniCheckoutStateUnreadable` when it has none. */
export interface PuniCheckoutStateResource {
  read(root: string): { readonly head: string; readonly tree: string };
  filesOf(root: string, commit: string): ReadonlySet<string>;
  mainCheckout(root: string): string;
  destination(root: string, remote: string): string;
  /** As they are written, before git rewrites any. */
  configuredUrls(root: string, remote: string): readonly string[];
  blobAt(root: string, commit: string, path: string): string | undefined;
  defaultTip(root: string, remote: string): { readonly branch: string; readonly commit: string };
}

export interface PuniPlanningRunRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly planningSettings: PuniPlanningSettingsResolver;
}

export interface PuniPlanningRunExports {
  readonly navigatorPlanningServices: PuniServiceTable<PuniPlanningWorkflowOperations>;
}
