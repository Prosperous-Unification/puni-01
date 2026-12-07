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
}

export type PuniCheckCommandBindings = PuniCommandBindingTable<PuniCheckCommandSignatures>;

export interface PuniCheckExports {
  readonly burokratCheckServices: PuniServiceTable<PuniCheckCommandSignatures>;
  readonly latestRules: PuniLatestRules;
  readonly recordsCheck: PuniRecordsCheck;
}
