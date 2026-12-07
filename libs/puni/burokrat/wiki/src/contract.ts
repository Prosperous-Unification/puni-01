import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniProjectSource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

export interface PuniWikiMapRequest {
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

export interface PuniWikiRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly projectSources: readonly PuniProjectSource[];
}

export type PuniWikiMapInput = Omit<PuniWikiMapRequest, 'kind'>;

export interface PuniWikiMapPrinted {
  readonly text: string;
}

export interface PuniWikiCommandSignatures {
  readonly 'burokrat wiki map': {
    readonly request: PuniWikiMapRequest;
    readonly input: PuniWikiMapInput;
    readonly output: PuniWikiMapPrinted;
  };
}

export type PuniWikiCommandBindings = PuniCommandBindingTable<PuniWikiCommandSignatures>;

export interface PuniWikiExports {
  readonly burokratWikiServices: PuniServiceTable<PuniWikiCommandSignatures>;
}
