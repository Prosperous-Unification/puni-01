import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutFilesResource,
  PuniLatestRules,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable, PuniProgramBuildFacts } from '@puni-monorepo/shared-command';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';

export interface PuniRepoInitRequest {
  readonly kind: 'burokrat repo init';
  readonly name: string;
  readonly owner?: string | undefined;
}

export interface PuniCreatedRepository {
  readonly root: string;
  readonly url: string;
  readonly hasGit: boolean;
}

export interface PuniCreatedPair {
  readonly state: PuniCreatedRepository;
  readonly records: PuniCreatedRepository;
}

export type PuniRepoInitOutcome = ({ readonly kind: 'created' } & PuniCreatedPair) | PuniCallStop;

export interface PuniRepositoryPairCreator {
  init(cwd: string, input: PuniRepoInitInput): PuniRepoInitOutcome;
}

export interface PuniRepoUpgradeRequest {
  readonly kind: 'burokrat repo upgrade';
}

export type PuniRepoUpgraded =
  | { readonly kind: 'upgraded'; readonly from: number; readonly to: number }
  | {
      readonly kind: 'current';
      readonly rulesVersion: number;
      /** puni.json pinned it under the older `rules` key, now rewritten to `rules-version`. */
      readonly rekeyed: boolean;
    }
  | {
      readonly kind: 'failing';
      readonly from: number;
      readonly to: number;
      readonly findings: Readonly<Record<PuniRepositoryType, readonly PuniRuleFinding[]>>;
    };

export type PuniRepoUpgradeOutcome = PuniRepoUpgraded | PuniCallStop;

export interface PuniRulesPinUpgrader {
  upgrade(cwd: string): PuniRepoUpgradeOutcome;
}

export interface PuniRepoRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly programSource: PuniProgramBuildFacts;
  readonly latestRules: PuniLatestRules;
}

export type PuniRepoInitInput = Omit<PuniRepoInitRequest, 'kind'>;

export type PuniRepoUpgradeInput = Readonly<Record<string, never>>;

export interface PuniRepoCommandSignatures {
  readonly 'burokrat repo init': {
    readonly request: PuniRepoInitRequest;
    readonly input: PuniRepoInitInput;
    readonly output: PuniCreatedPair;
  };
  readonly 'burokrat repo upgrade': {
    readonly request: PuniRepoUpgradeRequest;
    readonly input: PuniRepoUpgradeInput;
    readonly output: PuniRepoUpgraded;
  };
}

export type PuniRepoCommandBindings = PuniCommandBindingTable<PuniRepoCommandSignatures>;

export interface PuniRepoExports {
  readonly burokratRepoServices: PuniServiceTable<PuniRepoCommandSignatures>;
}
