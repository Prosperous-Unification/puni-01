import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutFilesResource,
  PuniLatestRules,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
  PuniRulesVersionKey,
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

type PuniRepoInitOutcome = ({ readonly kind: 'created' } & PuniCreatedPair) | PuniCallStop;

export interface PuniRepositoryPairCreator {
  init(cwd: string, input: PuniRepoInitInput): PuniRepoInitOutcome;
}

interface PuniRepoUpgradeRequest {
  readonly kind: 'burokrat repo upgrade';
}

type PuniRepoUpgraded =
  | { readonly kind: 'upgraded'; readonly from: number; readonly to: number }
  | {
      readonly kind: 'current';
      readonly rulesVersion: number;
      readonly rekeyedFrom?: PuniRulesVersionKey;
    }
  | {
      readonly kind: 'failing';
      readonly from: number;
      readonly to: number;
      readonly findings: Readonly<Record<PuniRepositoryType, readonly PuniRuleFinding[]>>;
    };

type PuniRepoUpgradeOutcome = PuniRepoUpgraded | PuniCallStop;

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

type PuniRepoUpgradeInput = Readonly<Record<string, never>>;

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
