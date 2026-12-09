import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCommandCatalog,
  PuniCommandBindingTable,
  PuniProgramBuildFacts,
} from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFilesResource,
  PuniLatestRules,
  PuniProjectScopeResource,
  PuniProjectSource,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
  PuniSourceReader,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniRecordsCatalog, PuniRecordsCheck } from '@puni-monorepo/shared-records';
import type { PuniCheckBacking } from './principles';

export interface PuniCheckRequest {
  readonly kind: 'burokrat check';
  readonly repo?: PuniRepositoryType | undefined;
  readonly project?: string | undefined;
  readonly crossProjectLinks?: boolean | undefined;
  readonly staged?: boolean | undefined;
  readonly commits?: string | undefined;
  readonly merged?: boolean | undefined;
}

export type PuniCheckInput = Omit<PuniCheckRequest, 'kind'>;

export interface PuniPrinciplesRequest {
  readonly kind: 'burokrat principles';
}

/** One principle of AGENTS.md, or `public` or `shape`, with the repository rules that back it. */
export interface PuniBackedPrinciple {
  readonly id: PuniCheckBacking;
  readonly title: string;
  readonly rules: readonly string[];
  readonly lintRules: readonly string[];
}

export interface PuniPrioritiesRequest {
  readonly kind: 'burokrat priorities';
}

/** A priority level of a test: its tag id, what it covers and examples of what it holds. */
export interface PuniTestPriority {
  readonly id: string;
  readonly title: string;
  readonly covers: string;
  readonly examples: readonly string[];
}

/** How a test carries its priority and how levels order, the levels highest first, and the smoke tests. */
export interface PuniTestPriorityListing {
  readonly marking: { readonly tag: string; readonly order: string; readonly unsure: string };
  readonly levels: readonly PuniTestPriority[];
  readonly smoke: {
    readonly run: string;
    readonly runs: string;
    readonly when: string;
    readonly choose: string;
  };
}

export interface PuniNewerRules {
  readonly pin: number;
  readonly ids: readonly string[];
}

export interface PuniCheckVerdict {
  readonly summary: string;
  readonly findings: readonly PuniRuleFinding[];
  readonly newer?: PuniNewerRules | undefined;
}

export interface PuniRepositoryChecker {
  check(request: PuniCheckInput, cwd: string): PuniCheckVerdict;
}

export interface PuniCheckRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
  readonly projectSources: readonly PuniProjectSource[];
  readonly sourceReaders: readonly PuniSourceReader[];
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly commandCatalog: PuniCommandCatalog;
  readonly programSource: PuniProgramBuildFacts;
  readonly workflowDeclarations: { read(text: string): unknown };
}

export interface PuniCheckCommandSignatures {
  readonly 'burokrat check': {
    readonly request: PuniCheckRequest;
    readonly input: PuniCheckInput;
    readonly output: PuniCheckVerdict;
  };
  readonly 'burokrat principles': {
    readonly request: PuniPrinciplesRequest;
    readonly input: Readonly<Record<string, never>>;
    readonly output: readonly PuniBackedPrinciple[];
  };
  readonly 'burokrat priorities': {
    readonly request: PuniPrioritiesRequest;
    readonly input: Readonly<Record<string, never>>;
    readonly output: PuniTestPriorityListing;
  };
}

export type PuniCheckCommandBindings = PuniCommandBindingTable<PuniCheckCommandSignatures>;

export interface PuniCheckExports {
  readonly burokratCheckServices: PuniServiceTable<PuniCheckCommandSignatures>;
  readonly latestRules: PuniLatestRules;
  readonly recordsCheck: PuniRecordsCheck;
}
