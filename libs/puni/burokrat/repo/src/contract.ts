import type { Services } from '@puni-monorepo/shared-service';
import type {
  CheckoutFilesResource,
  LatestRules,
  RepositoryRegistryResource,
  RepositoryType,
} from '@puni-monorepo/shared-checkout';
import type { Commands, ProgramSource } from '@puni-monorepo/shared-command';
import type { Finding } from '@puni-monorepo/shared-failures';

/** A parsed `repo init` request: the new system's name and, if given, its GitHub owner. */
export interface RepoInitRequest {
  readonly kind: 'burokrat repo init';
  readonly name: string;
  readonly owner?: string | undefined;
}

/** A repository `repo init` created: its absolute root and the GitHub URL it is registered at. */
export interface CreatedRepository {
  readonly root: string;
  readonly url: string;
  /** Whether the root held a `.git` before, so it needs no `git init`. */
  readonly hasGit: boolean;
}

/**
 * What `repo init` did: the governed pair it created, a `refused` command line, or a
 * `defective` shipped `AGENTS.md`, each with its one-line reason.
 */
export type RepoInitOutcome =
  | {
      readonly kind: 'created';
      readonly state: CreatedRepository;
      readonly records: CreatedRepository;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "set up a governed repository pair". */
export interface RepositoryPairSetup {
  /**
   * Creates the system-state repository `request` names in the empty directory `cwd`, and its
   * records repository beside it.
   */
  init(cwd: string, request: RepoInitRequest): RepoInitOutcome;
}

/** A parsed `repo upgrade` request: it takes no options. */
export interface RepoUpgradeRequest {
  readonly kind: 'burokrat repo upgrade';
}

/**
 * What `repo upgrade` did: raised the pin `from` one epoch `to` the latest, found the pin
 * already `current`, found a repository of the project `failing` the latest rules (the findings
 * of each) and changed nothing, or a `refused` pin, or a `defective` repository or shipped
 * `AGENTS.md`, each with its one-line reason.
 */
export type RepoUpgradeOutcome =
  | { readonly kind: 'upgraded'; readonly from: number; readonly to: number }
  | { readonly kind: 'current'; readonly epoch: number }
  | {
      readonly kind: 'failing';
      readonly from: number;
      readonly to: number;
      readonly findings: Readonly<Record<RepositoryType, readonly Finding[]>>;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "raise a repository's rules pin to the latest epoch". */
export interface RulesPinUpgrade {
  /** Raises the pin of the system-state repository of the nearest `puni.json` at or above `cwd`. */
  upgrade(cwd: string): RepoUpgradeOutcome;
}

/** What the repo module needs from its host. */
export interface RepoRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly programSource: ProgramSource;
  readonly latestRules: LatestRules;
}

/** The pair `repo init` created: each repository's root, URL and whether it held `.git`. */
export interface CreatedPair {
  readonly state: CreatedRepository;
  readonly records: CreatedRepository;
}

/** What `repo upgrade` found and did, when it was neither refused nor defective. */
export type RepoUpgraded = Exclude<RepoUpgradeOutcome, { readonly kind: 'refused' | 'defective' }>;

/** A `repo init` call's input: the repository name, and its owner when not the default. */
export type RepoInitInput = Omit<RepoInitRequest, 'kind'>;

/** A `repo upgrade` call's input, which holds nothing: the call's workspace says where. */
export type RepoUpgradeInput = Readonly<Record<string, never>>;

/** The leaves of the repo group, by command path. */
export interface RepoLeaves {
  readonly 'burokrat repo init': {
    readonly request: RepoInitRequest;
    readonly input: RepoInitInput;
    readonly output: CreatedPair;
  };
  readonly 'burokrat repo upgrade': {
    readonly request: RepoUpgradeRequest;
    readonly input: RepoUpgradeInput;
    readonly output: RepoUpgraded;
  };
}

/** The commands of the repo group, as the command line runs them. */
export type RepoCommands = Commands<RepoLeaves>;

/** What the repo module exports: the services of its leaves, by command path. */
export interface RepoExports {
  readonly burokratRepoServices: Services<RepoLeaves>;
}
