import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';

/** A parsed `resources create` request: the new resource's name and the commit it starts at. */
export interface PuniResourcesCreateRequest {
  readonly kind: 'dash resources create';
  readonly name: string;
  /** A commit, branch or other ref of the system-state repository. */
  readonly from: string;
}

/** A parsed `resources list` request. */
export interface PuniResourcesListRequest {
  readonly kind: 'dash resources list';
}

/** A parsed `resources exec` request: the resource, and the command to run in it. */
export interface PuniResourcesExecRequest {
  readonly kind: 'dash resources exec';
  readonly name: string;
  readonly command: readonly string[];
}

/** A parsed `resources remove` request; `force` discards changes and unmerged commits. */
export interface PuniResourcesRemoveRequest {
  readonly kind: 'dash resources remove';
  readonly name: string;
  readonly force: boolean;
}

/**
 * A resource: a disposable git worktree of the system-state repository at
 * `<main worktree>/.worktrees/<name>`, on the branch `resources/<name>`. A worktree anywhere
 * else, or on any other branch, is never a resource.
 */
export interface PuniResourceWorktree {
  readonly name: string;
  readonly branch: string;
  /** Its absolute path, as git spells it. */
  readonly path: string;
  /** Whether `git status` shows nothing changed in it. */
  readonly clean: boolean;
}

/** How a command run in a resource ended: its exit code, or why it never started. */
export type PuniResourceRunOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** The resources of one system-state repository, reached through git. */
export interface PuniWorktreesResource {
  /**
   * The main worktree of the repository whose worktree is `root`.
   *
   * @throws PuniResourceGitFailed when git cannot list the worktrees.
   */
  findMain(root: string): string;
  /**
   * The resources of the repository whose main worktree is `main`, sorted by name.
   *
   * @throws PuniResourceGitFailed when git cannot list the worktrees or their changes.
   */
  list(main: string): readonly PuniResourceWorktree[];
  /**
   * The resource `name`, read as {@link PuniWorktreesResource.list} reads.
   *
   * @throws PuniResourceUnknown listing the resources when none is called `name`.
   */
  find(main: string, name: string): PuniResourceWorktree;
  /**
   * Creates the resource `name` on a new branch starting at `from`.
   *
   * @throws PuniResourceNameRefused when `name` is not lower-case letters and digits joined by
   *   single hyphens.
   * @throws PuniResourceExists when a worktree already stands at its path or its branch exists.
   * @throws PuniResourceGitFailed when git cannot list or add it, an unknown `from` included.
   */
  create(main: string, name: string, from: string): PuniResourceWorktree;
  /**
   * Removes the resource `name` and its branch. Without `force`, a worktree with changes or a
   * branch holding a commit the main worktree's `HEAD` lacks is refused before anything is
   * removed; with `force`, both are discarded.
   *
   * @throws PuniResourceUnknown listing the resources when none is called `name`.
   * @throws PuniResourceNotDisposable naming every reason when it is refused.
   * @throws PuniResourceGitFailed when git cannot list or remove it.
   */
  remove(main: string, name: string, force: boolean): PuniResourceWorktree;
  /** Runs `command` in the worktree at `path`, attached to this terminal. */
  run(path: string, command: readonly string[]): PuniResourceRunOutcome;
}

/**
 * What a resources command did: `done` with its result, a `refused` command line, or a `failed`
 * repository or git, each with its one-line reason.
 */
export type PuniResourcesOutcome<Done> =
  | { readonly kind: 'done'; readonly done: Done }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** The capability "manage disposable worktrees of the system-state repository". */
export interface PuniResourceWorktreeManager {
  /** Creates the resource `name` starting at `from`; `cwd` finds the system-state repository. */
  create(cwd: string, name: string, from: string): PuniResourcesOutcome<PuniResourceWorktree>;
  /** Every resource of the system-state repository found from `cwd`. */
  list(cwd: string): PuniResourcesOutcome<readonly PuniResourceWorktree[]>;
  /** Runs `command` in the resource `name`, attached to this terminal. */
  exec(
    cwd: string,
    name: string,
    command: readonly string[],
  ): PuniResourcesOutcome<PuniResourceRunOutcome>;
  /** Removes the resource `name` and its branch; `force` discards what would be lost. */
  remove(cwd: string, name: string, force: boolean): PuniResourcesOutcome<PuniResourceWorktree>;
}

/**
 * What the resources module needs from its host: the registry, and `git` and `processRunner`,
 * which the worktrees resource names in `PuniWorktreesResourceRequirements` because only a resource
 * sees the ports.
 */
export interface PuniResourcesRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

/** A `resources create` call's input: the new resource's name and the commit it starts at. */
export type PuniResourcesCreateInput = Omit<PuniResourcesCreateRequest, 'kind'>;
/** A `resources list` call's input, which holds nothing: the call's workspace says where. */
export type PuniResourcesListInput = Readonly<Record<string, never>>;
/** A `resources exec` call's input: the resource, and the command to run in it. */
export type PuniResourcesExecInput = Omit<PuniResourcesExecRequest, 'kind'>;
/** A `resources remove` call's input: the resource, and whether to discard what would be lost. */
export type PuniResourcesRemoveInput = Omit<PuniResourcesRemoveRequest, 'kind'>;

/** How a command run in a resource ended once it started: its exit code. */
export type PuniResourceRunExited = Extract<PuniResourceRunOutcome, { readonly kind: 'exited' }>;

/** The command signatures of the resources group, by command path. */
export interface PuniResourcesCommandSignatures {
  readonly 'dash resources create': {
    readonly request: PuniResourcesCreateRequest;
    readonly input: PuniResourcesCreateInput;
    readonly output: PuniResourceWorktree;
  };
  readonly 'dash resources list': {
    readonly request: PuniResourcesListRequest;
    readonly input: PuniResourcesListInput;
    readonly output: readonly PuniResourceWorktree[];
  };
  readonly 'dash resources exec': {
    readonly request: PuniResourcesExecRequest;
    readonly input: PuniResourcesExecInput;
    readonly output: PuniResourceRunExited;
  };
  readonly 'dash resources remove': {
    readonly request: PuniResourcesRemoveRequest;
    readonly input: PuniResourcesRemoveInput;
    readonly output: PuniResourceWorktree;
  };
}

/** The commands of the resources group, as the command line runs them. */
export type PuniResourcesCommandBindings = PuniCommandBindingTable<PuniResourcesCommandSignatures>;

/** What the resources module exports: the services of its commands, by command path. */
export interface PuniResourcesExports {
  readonly dashResourcesServices: PuniServiceTable<PuniResourcesCommandSignatures>;
}
