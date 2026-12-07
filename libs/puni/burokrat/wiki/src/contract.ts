import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniProjectSource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

/**
 * A parsed `wiki map` request: print the root of the map, or with `partition` the wiki section or
 * partition it names.
 */
export interface PuniWikiMapRequest {
  readonly kind: 'burokrat wiki map';
  readonly partition?: string | undefined;
}

/**
 * What printing the map gave: its text; an argument naming no section or partition the map
 * shows, with every one it does; or why it cannot be printed.
 */
export type PuniWikiMapOutcome =
  | { readonly kind: 'printed'; readonly text: string }
  | {
      readonly kind: 'unknown';
      readonly argument: string;
      readonly partitions: readonly string[];
      readonly sections: readonly string[];
    }
  | { readonly kind: 'refused'; readonly reason: string };

/** The capability "print the map". */
export interface PuniWikiMapPrinter {
  /**
   * Renders the root of the map of the system-state repository found from `cwd`, or with
   * `argument` the wiki section or partition it names, writing nothing.
   */
  print(cwd: string, argument: string | undefined): PuniWikiMapOutcome;
}

/** What the wiki module needs from its host: the checkout resources and the project sources. */
export interface PuniWikiRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly projectSources: readonly PuniProjectSource[];
}

/** A `wiki map` call's input: the section or partition to print, or none for the root. */
export type PuniWikiMapInput = Omit<PuniWikiMapRequest, 'kind'>;

/** The map `wiki map` printed: its text. */
export interface PuniWikiMapPrinted {
  readonly text: string;
}

/** The command signatures of the wiki group, by command path. */
export interface PuniWikiCommandSignatures {
  readonly 'burokrat wiki map': {
    readonly request: PuniWikiMapRequest;
    readonly input: PuniWikiMapInput;
    readonly output: PuniWikiMapPrinted;
  };
}

/** The commands of the wiki group, as the command line runs them. */
export type PuniWikiCommandBindings = PuniCommandBindingTable<PuniWikiCommandSignatures>;

/** What the wiki module exports: the services of its commands, by command path. */
export interface PuniWikiExports {
  readonly burokratWikiServices: PuniServiceTable<PuniWikiCommandSignatures>;
}
