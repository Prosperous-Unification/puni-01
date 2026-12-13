import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniGlossarySection,
  PuniProjectSource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

interface PuniWikiMapRequest {
  readonly kind: 'burokrat wiki map';
  readonly partition?: string | undefined;
}

export type PuniWikiMapOutcome =
  | { readonly kind: 'printed'; readonly text: string }
  | {
      readonly kind: 'unknown';
      readonly argument: string;
      readonly partitions: readonly string[];
      readonly sections: readonly string[];
    }
  | PuniCallStop;

export interface PuniWikiMapPrinter {
  print(cwd: string, argument: string | undefined): PuniWikiMapOutcome;
}

interface PuniWikiGlossaryRequest {
  readonly kind: 'burokrat wiki glossary';
  readonly term?: string | undefined;
  readonly search?: string | undefined;
  readonly section?: PuniGlossarySection | undefined;
  readonly json?: boolean | undefined;
}

/** `unknown` carries what its refusal offers instead: every term held, in page order, and the command that lists them. */
export type PuniWikiGlossaryOutcome =
  | { readonly kind: 'printed'; readonly text: string }
  | {
      readonly kind: 'unknown';
      readonly term: string;
      readonly terms: readonly string[];
      readonly glossaryCommand: string;
    }
  | PuniCallStop;

/** An exact lookup prints one entry. Listing and search print a collection. */
export interface PuniWikiGlossaryPrinter {
  print(cwd: string, input: PuniWikiGlossaryInput): PuniWikiGlossaryOutcome;
}

export interface PuniWikiRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly projectSources: readonly PuniProjectSource[];
}

type PuniWikiMapInput = Omit<PuniWikiMapRequest, 'kind'>;

export interface PuniWikiMapPrinted {
  readonly text: string;
}

export type PuniWikiGlossaryInput = Omit<PuniWikiGlossaryRequest, 'kind'>;

export interface PuniWikiGlossaryPrinted {
  readonly text: string;
}

/** Paths in printed Markdown, and in Markdown held by printed JSON, are relative to the system-state root, even from a subdirectory. */
export interface PuniWikiCommandSignatures {
  readonly 'burokrat wiki map': {
    readonly request: PuniWikiMapRequest;
    readonly input: PuniWikiMapInput;
    readonly output: PuniWikiMapPrinted;
  };
  readonly 'burokrat wiki glossary': {
    readonly request: PuniWikiGlossaryRequest;
    readonly input: PuniWikiGlossaryInput;
    readonly output: PuniWikiGlossaryPrinted;
  };
}

export type PuniWikiCommandBindings = PuniCommandBindingTable<PuniWikiCommandSignatures>;

export interface PuniWikiExports {
  readonly burokratWikiServices: PuniServiceTable<PuniWikiCommandSignatures>;
}
