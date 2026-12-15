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

type PuniUiAddInput = Omit<PuniUiAddRequest, 'kind'>;
type PuniUiTestBrowserInput = Omit<PuniUiTestBrowserRequest, 'kind'>;
/** An option left out, or `undefined`, takes the default of the design app's program. */
type PuniUiDesignSystemInput = Partial<Omit<PuniUiDesignSystemRequest, 'kind'>>;

export interface PuniKitWorkspaceResource {
  /**
   * Answers the new files, as paths from the repository's root, and changes no other file. A run
   * that shadcn fails writes none.
   */
  generateComponent(root: string, component: string): readonly string[];
  /**
   * Makes `files`, paths from the repository's root, import the kit's other files by relative path.
   * Fails naming every file of the kit, new or old, that imports through the alias or `cn`.
   */
  relinkImports(root: string, files: readonly string[]): void;
}

export interface PuniBrowserTestsResource {
  run(root: string, project: string): PuniAttachedProcessOutcome;
}

export interface PuniDesignAppResource {
  /** `out` is absolute: the program runs from the repository's root. */
  writeDesignSystem(root: string, options: PuniUiDesignSystemInput): PuniAttachedProcessOutcome;
}

export interface PuniUiRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
}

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
}

export type PuniUiCommandBindings = PuniCommandBindingTable<PuniUiCommandSignatures>;

export interface PuniUiExports {
  readonly dashUiServices: PuniServiceTable<PuniUiCommandSignatures>;
}
