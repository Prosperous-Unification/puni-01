import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniAttachedProcessExited,
  PuniAttachedProcessOutcome,
  PuniCommandBindingTable,
} from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniProjectScopeResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

export interface PuniUiAddRequest {
  readonly kind: 'dash ui add';
  readonly component: string;
}

export interface PuniUiTestBrowserRequest {
  readonly kind: 'dash ui test-browser';
  readonly project: string;
}

export interface PuniUiDesignSystemRequest {
  readonly kind: 'dash ui design-system';
  readonly title: string | undefined;
  readonly out: string | undefined;
}

export interface PuniUiDesignCheckRequest {
  readonly kind: 'dash ui design-check';
  readonly paths: readonly string[];
}

type PuniUiAddInput = Omit<PuniUiAddRequest, 'kind'>;
type PuniUiTestBrowserInput = Omit<PuniUiTestBrowserRequest, 'kind'>;
/** An option left out, or `undefined`, takes the default of the design app's program. */
type PuniUiDesignSystemInput = Partial<Omit<PuniUiDesignSystemRequest, 'kind'>>;

export interface PuniKitWorkspaceResource {
  /** Returns new files (root-relative), changing no others; a failing shadcn run writes none. */
  generateComponent(root: string, component: string): readonly string[];
  /** Relinks `files` (root-relative) relatively; fails naming kit files using the alias or `cn`. */
  relinkImports(root: string, files: readonly string[]): void;
}

export interface PuniBrowserTestsResource {
  run(root: string, project: string): PuniAttachedProcessOutcome;
}

export interface PuniDesignAppResource {
  /** `out` is absolute: the program runs from the repository's root. */
  writeDesignSystem(root: string, options: PuniUiDesignSystemInput): PuniAttachedProcessOutcome;
  /** Runs the design check in `cwd`, which `paths` are read from, with the program of `root`. */
  checkDesign(root: string, cwd: string, paths: readonly string[]): PuniAttachedProcessOutcome;
}

export interface PuniUiRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
}

/** The commands of `puni dash ui`: add, test-browser, design-system and design-check. */
export interface PuniUiCommandSignatures {
  readonly 'dash ui add': {
    readonly request: PuniUiAddRequest;
    readonly input: PuniUiAddInput;
    /** The files written, as paths from the repository's root. */
    readonly output: { readonly files: readonly string[] };
  };
  readonly 'dash ui test-browser': {
    readonly request: PuniUiTestBrowserRequest;
    readonly input: PuniUiTestBrowserInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ui design-system': {
    readonly request: PuniUiDesignSystemRequest;
    readonly input: PuniUiDesignSystemInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ui design-check': {
    readonly request: PuniUiDesignCheckRequest;
    readonly input: Omit<PuniUiDesignCheckRequest, 'kind'>;
    readonly output: PuniAttachedProcessExited;
  };
}

export type PuniUiCommandBindings = PuniCommandBindingTable<PuniUiCommandSignatures>;

export interface PuniUiExports {
  readonly dashUiServices: PuniServiceTable<PuniUiCommandSignatures>;
}
