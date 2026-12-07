import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutFilesResource,
  PuniLatestRules,
  PuniRepositoryRegistryResource,
  PuniRepositoryType,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable, PuniProgramBuildFacts } from '@puni-monorepo/shared-command';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';

/** A parsed `repo init` request: the new system's name and, if given, its GitHub owner. */
export interface PuniRepoInitRequest {
  readonly kind: 'burokrat repo init';
  readonly name: string;
  readonly owner?: string | undefined;
}

/** A repository `repo init` created: its absolute root and the GitHub URL it is registered at. */
export interface PuniCreatedRepository {
  readonly root: string;
  readonly url: string;
  /** Whether the root held a `.git` before, so it needs no `git init`. */
  readonly hasGit: boolean;
}

/**
 * What `repo init` did: the governed pair it created, a `refused` command line, or a
 * `defective` shipped `AGENTS.md`, each with its one-line reason.
 */
export type PuniRepoInitOutcome =
  | {
      readonly kind: 'created';
      readonly state: PuniCreatedRepository;
      readonly records: PuniCreatedRepository;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "set up a governed repository pair". */
export interface PuniRepositoryPairCreator {
  /**
   * Creates the system-state repository `request` names in the empty directory `cwd`, and its
   * records repository beside it.
   */
  init(cwd: string, request: PuniRepoInitRequest): PuniRepoInitOutcome;
}

/** A parsed `repo upgrade` request: it takes no options. */
export interface PuniRepoUpgradeRequest {
  readonly kind: 'burokrat repo upgrade';
}

/**
 * What `repo upgrade` did: raised the pin `from` one epoch `to` the latest, found the pin
 * already `current`, found a repository of the project `failing` the latest rules (the findings
 * of each) and changed nothing, or a `refused` pin, or a `defective` repository or shipped
 * `AGENTS.md`, each with its one-line reason.
 */
export type PuniRepoUpgradeOutcome =
  | { readonly kind: 'upgraded'; readonly from: number; readonly to: number }
  | { readonly kind: 'current'; readonly epoch: number }
  | {
      readonly kind: 'failing';
      readonly from: number;
      readonly to: number;
      readonly findings: Readonly<Record<PuniRepositoryType, readonly PuniRuleFinding[]>>;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "raise a repository's rules pin to the latest epoch". */
export interface PuniRulesPinUpgrader {
  /** Raises the pin of the system-state repository of the nearest `puni.json` at or above `cwd`. */
  upgrade(cwd: string): PuniRepoUpgradeOutcome;
}

/** What the repo module needs from its host. */
export interface PuniRepoRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly programSource: PuniProgramBuildFacts;
  readonly latestRules: PuniLatestRules;
}

/** The pair `repo init` created: each repository's root, URL and whether it held `.git`. */
export interface PuniCreatedPair {
  readonly state: PuniCreatedRepository;
  readonly records: PuniCreatedRepository;
}

/** What `repo upgrade` found and did, when it was neither refused nor defective. */
export type PuniRepoUpgraded = Exclude<
  PuniRepoUpgradeOutcome,
  { readonly kind: 'refused' | 'defective' }
>;

/** A `repo init` call's input: the repository name, and its owner when not the default. */
export type PuniRepoInitInput = Omit<PuniRepoInitRequest, 'kind'>;

/** A `repo upgrade` call's input, which holds nothing: the call's workspace says where. */
export type PuniRepoUpgradeInput = Readonly<Record<string, never>>;

/** The command signatures of the repo group, by command path. */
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

/** The commands of the repo group, as the command line runs them. */
export type PuniRepoCommandBindings = PuniCommandBindingTable<PuniRepoCommandSignatures>;

/** What the repo module exports: the services of its commands, by command path. */
export interface PuniRepoExports {
  readonly burokratRepoServices: PuniServiceTable<PuniRepoCommandSignatures>;
}
