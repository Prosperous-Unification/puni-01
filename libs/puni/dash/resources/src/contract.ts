import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniAttachedProcessExited,
  PuniAttachedProcessOutcome,
  PuniCommandBindingTable,
} from '@puni-monorepo/shared-command';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';

export interface PuniResourcesCreateRequest {
  readonly kind: 'dash resources create';
  readonly name: string;
  readonly from: string;
}

export interface PuniResourcesListRequest {
  readonly kind: 'dash resources list';
}

export interface PuniResourcesExecRequest {
  readonly kind: 'dash resources exec';
  readonly name: string;
  readonly command: readonly string[];
}

export interface PuniResourcesRemoveRequest {
  readonly kind: 'dash resources remove';
  readonly name: string;
  readonly force: boolean;
}

/** A worktree anywhere else, or on any other branch, is never a resource. */
export interface PuniResourceWorktree {
  readonly name: string;
  readonly branch: string;
  readonly path: string;
  readonly clean: boolean;
}

export interface PuniWorktreesResource {
  findMain(root: string): string;
  list(main: string): readonly PuniResourceWorktree[];
  find(main: string, name: string): PuniResourceWorktree;
  create(main: string, name: string, from: string): PuniResourceWorktree;
  /**
   * Without `force`, a worktree with changes or a branch holding a commit the main worktree's
   * `HEAD` lacks is refused before anything is removed.
   */
  remove(main: string, name: string, force: boolean): PuniResourceWorktree;
  run(path: string, command: readonly string[]): PuniAttachedProcessOutcome;
}

export type PuniResourcesOutcome<Done> =
  { readonly kind: 'done'; readonly done: Done } | PuniCallStop;

export interface PuniResourceWorktreeManager {
  create(cwd: string, name: string, from: string): PuniResourcesOutcome<PuniResourceWorktree>;
  list(cwd: string): PuniResourcesOutcome<readonly PuniResourceWorktree[]>;
  exec(
    cwd: string,
    name: string,
    command: readonly string[],
  ): PuniResourcesOutcome<PuniAttachedProcessOutcome>;
  remove(cwd: string, name: string, force: boolean): PuniResourcesOutcome<PuniResourceWorktree>;
}

export interface PuniResourcesRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

export type PuniResourcesCreateInput = Omit<PuniResourcesCreateRequest, 'kind'>;
export type PuniResourcesListInput = Readonly<Record<string, never>>;
export type PuniResourcesExecInput = Omit<PuniResourcesExecRequest, 'kind'>;
export type PuniResourcesRemoveInput = Omit<PuniResourcesRemoveRequest, 'kind'>;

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
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash resources remove': {
    readonly request: PuniResourcesRemoveRequest;
    readonly input: PuniResourcesRemoveInput;
    readonly output: PuniResourceWorktree;
  };
}

export type PuniResourcesCommandBindings = PuniCommandBindingTable<PuniResourcesCommandSignatures>;

export interface PuniResourcesExports {
  readonly dashResourcesServices: PuniServiceTable<PuniResourcesCommandSignatures>;
}
