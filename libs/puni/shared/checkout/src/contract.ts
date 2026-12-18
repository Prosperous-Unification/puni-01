import type {
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniPathKind,
} from '@puni-monorepo/shared-ports';
import type { PuniMapProjectsReading } from './map-sources';
import type { PuniCheckScope, PuniRepositoryProject, PuniProjectScope } from './ownership';
import type {
  PuniRegisteredRepository,
  PuniRepositoryRegistry,
  PuniRepositoryType,
} from './registry';

export type {
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniGitListing,
} from '@puni-monorepo/shared-ports';

export interface PuniRepositoryRegistryResource {
  /** Throws PuniRegistryMissing when no `puni.json` exists at or above `cwd`, up to the file system root. */
  locate(cwd: string): PuniRegisteredRepository;
  /** Looks beside the checkout a run opened `found` from, beside `found`, then beside the main checkout of its worktree. */
  resolve(found: PuniRegisteredRepository, type: PuniRepositoryType): PuniRegisteredRepository;
}

export interface PuniRepositoryPairsRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly git: PuniGit;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

export interface PuniRepositoryPairsResource {
  /**
   * The system-state checkout that governs the Git checkout holding `cwd`: that checkout itself, or
   * the one beside it that registers it as its records. Unlike the registry's `locate` it never looks above the
   * Git root, so a project nested in a governed checkout is not taken for part of it.
   */
  locateState(cwd: string): PuniStateLookup;
  /** The records checkout the registry resolves, once its Git root and origin show it is the registered one. */
  locateRecords(state: PuniRegisteredRepository): PuniRecordsLookup;
}

export interface PuniRecordsCheckout {
  readonly root: string;
  /** Shared by every worktree of the repository. */
  readonly gitDirectory: string;
}

export type PuniStateLookup =
  | {
      readonly kind: 'found';
      readonly state: PuniRegisteredRepository;
      /** The records checkout holding `cwd`; `undefined` when `cwd` is in the state checkout. */
      readonly enteredRecords: PuniRecordsCheckout | undefined;
    }
  | {
      /** Most such checkouts have nothing to do with PUNI. */
      readonly kind: 'unregistered';
      readonly root: string;
      /** From the checkout's own `puni.json`, which then declares it system-records. */
      readonly registry: PuniRepositoryRegistry | undefined;
      /** Why a state checkout that could have registered it did not. */
      readonly problems: readonly string[];
    }
  | { readonly kind: 'outside-git' };

type PuniRecordsLookup =
  | { readonly kind: 'found'; readonly records: PuniRecordsCheckout }
  | { readonly kind: 'unusable'; readonly reason: string };

export interface PuniCheckoutEntry {
  readonly path: string;
  readonly kind: Exclude<PuniPathKind, 'absent'>;
}

/** As first listed (a new checkout sees later changes), git-ignored paths hidden, byte-sorted. */
export interface PuniCheckoutFiles {
  readonly root: string;
  readText(path: string): string;
  /** A final symlink is not followed; a path below a file is `absent`. */
  describe(path: string): PuniPathKind;
  /** Follows a symlink to its target. Never throws. */
  exists(path: string): boolean;
  /** Unlike `exists`, hides what git ignores, so a judgement over it is the same in every checkout of a commit. */
  isShown(path: string): boolean;
  readLinkTarget(path: string): string;
  readHeadCommit(): string;
  listVisible(scope: PuniCheckScope): readonly string[];
  listVisibleEntries(): readonly PuniCheckoutEntry[];
  /** The one listing that shows a symlink's target as git records it, and a gitlink; a staged or commit view lists none. */
  listIndexEntries(scope: PuniCheckScope): readonly PuniGitIndexEntry[];
  /** Any path outside the write area of the checkout's type is refused with `PuniCheckoutPathRefused`. */
  write(path: string, text: string): void;
  createFile(path: string, text: string): 'created' | 'exists';
}

export type PuniNewCheckoutPlace = 'empty-directory' | 'absent';

export interface PuniNewCheckout {
  readonly root: string;
  write(path: string, text: string): void;
  link(path: string, target: string): void;
}

/** The message has its own view. The integration view compares the commit with the branch it lands on. */
export interface PuniCommitCheckout {
  readonly fullHash: string;
  readonly shortHash: string;
  readonly files: PuniCheckoutFiles;
  readonly message: PuniCheckoutFiles;
  readonly readChange: () => PuniCommitChange;
  readonly readIntegration: (selects: (path: string) => boolean) => PuniIntegrationChange;
}

export interface PuniChangedFile {
  readonly path: string;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly others?: readonly (string | undefined)[];
}

/** A merge changes only the files whose text differs from that of every parent, as where it resolves a conflict. */
interface PuniCommitChange {
  readonly message: string;
  readonly files: readonly PuniChangedFile[];
}

export interface PuniIntegrationChange {
  readonly isMerge: boolean;
  readonly files: readonly Omit<PuniChangedFile, 'others'>[];
  readResult(path: string): string | undefined;
}

export interface PuniCheckoutFilesResource {
  open(root: string, type: PuniRepositoryType): PuniCheckoutFiles;
  /** Describing, existence and the `HEAD` commit still look at the working tree; every write is refused. */
  openStaged(root: string): PuniCheckoutFiles;
  /**
   * The files `commit` holds, as committed: neither the working tree nor the index is looked at, and
   * every write is refused. It lists regular files alone, no symlink or gitlink; `readHeadCommit`
   * gives `commit`. `type` is the checkout's, named in a refusal.
   */
  openCommitted(root: string, type: PuniRepositoryType, commit: string): PuniCheckoutFiles;
  /** In `files`, each path is read as the lines the commit adds, at their line numbers, every other line empty. */
  openCommits(root: string, base: string, head: string): readonly PuniCommitCheckout[];
  create(root: string, type: PuniRepositoryType, place: PuniNewCheckoutPlace): PuniNewCheckout;
}

export interface PuniProjectScopeResource {
  /** A `project.json` that does not parse or name its project is no project; its files belong to the enclosing one. */
  list(files: PuniCheckoutFiles): PuniRepositoryProject[];
  resolve(files: PuniCheckoutFiles, name: string): PuniProjectScope;
}

export interface PuniProjectSource {
  /** A setting a later rules version introduced is ignored below it, as the puni of that rules version ignored it. */
  readProjects(files: PuniCheckoutFiles, rulesVersion: number): PuniMapProjectsReading;
  readonly placementHint: string;
}

/** A half-open range `[start, end)` of character offsets. */
interface PuniSourceRange {
  readonly start: number;
  readonly end: number;
}

export interface PuniSourceDeclaration {
  readonly name: string;
  readonly exported: boolean;
  readonly reexported: boolean;
  /** Its doc comment excluded. */
  readonly range: PuniSourceRange;
}

/** Line `n` of `text` stands on line `line + n` of the file. */
export interface PuniDocComment {
  readonly line: number;
  readonly text: string;
}

interface PuniDocCommentLink {
  readonly target: string;
  /** 1-based. */
  readonly line: number;
  readonly head: string;
  readonly resolved: boolean;
  /** Another file augmenting the first name (see `PuniSourceReading.augmented`) may declare the member. */
  readonly memberMissing: boolean;
}

export interface PuniSourceReading {
  readonly declarations: readonly PuniSourceDeclaration[];
  readonly reexports: readonly string[];
  readonly signatures?: readonly PuniSourceOffering[] | undefined;
  readonly docComments: readonly PuniDocComment[];
  readonly links: readonly PuniDocCommentLink[];
  readonly ambient: readonly string[];
  readonly augmented: readonly PuniAugmentation[];
}

export interface PuniSourceOffering {
  readonly name: string;
  readonly signature: string;
  readonly doc: string;
  readonly aliases?: readonly string[];
}

export interface PuniAugmentation {
  readonly module: string;
  readonly name: string;
}

export interface PuniSourceReader {
  readonly extensions: readonly string[];
  /** A reader added later changes no verdict of a repository pinned before it. */
  readonly since: number;
  /**
   * Throws `PuniSourceUnreadable` for a fault of the text; `PuniSourceReaderUnusable` and
   * `PuniSourceReaderFailed` are defects of puni, never of the file.
   */
  read(text: string): PuniSourceReading;
  globals(root: string): PuniInstalledGlobals;
}

export interface PuniInstalledGlobals {
  readonly names: ReadonlySet<string>;
  readonly missing: readonly PuniMissingTypes[];
}

export interface PuniMissingTypes {
  readonly name: string;
  readonly listedIn: string;
}

export interface PuniSourceRegistry {
  extensions(rulesVersion: number): readonly string[];
  readerOf(path: string, rulesVersion: number): PuniSourceReader | undefined;
}
