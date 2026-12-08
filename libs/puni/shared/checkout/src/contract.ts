import type {
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniPathKind,
} from '@puni-monorepo/shared-ports';
import type { PuniMapProjectsReading } from './map-sources';
import type { PuniCheckScope, PuniRepositoryProject, PuniProjectScope } from './ownership';
import type { PuniRegisteredRepository, PuniRepositoryType } from './registry';

export type {
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniGitListing,
  PuniPathKind,
} from '@puni-monorepo/shared-ports';

export interface PuniCheckoutRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly git: PuniGit;
}

export interface PuniRepositoryRegistryResource {
  /** Throws PuniRegistryMissing when no `puni.json` exists at or above `cwd`, up to the file system root. */
  locate(cwd: string): PuniRegisteredRepository;
  /** Looks beside the checkout a run opened `found` from, beside `found`, then beside the main checkout of its worktree. */
  resolve(found: PuniRegisteredRepository, type: PuniRepositoryType): PuniRegisteredRepository;
}

export interface PuniCheckoutEntry {
  readonly path: string;
  readonly kind: Exclude<PuniPathKind, 'absent'>;
}

/**
 * Shows what git showed on its first listing; open a new checkout to see later changes. A path git
 * ignores is invisible, and every listing is sorted by its paths' bytes.
 */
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

/** The message is a view of its own, so that no path the commit adds can stand in for it. */
export interface PuniCommitCheckout {
  readonly fullHash: string;
  readonly shortHash: string;
  readonly files: PuniCheckoutFiles;
  readonly message: PuniCheckoutFiles;
  readonly readChange: () => PuniCommitChange;
}

export interface PuniChangedFile {
  readonly path: string;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly others?: readonly (string | undefined)[];
}

/** A merge changes only the files whose text differs from that of every parent, as where it resolves a conflict. */
export interface PuniCommitChange {
  readonly message: string;
  readonly files: readonly PuniChangedFile[];
}

export interface PuniCheckoutFilesResource {
  open(root: string, type: PuniRepositoryType): PuniCheckoutFiles;
  /** Describing, existence and the `HEAD` commit still look at the working tree; every write is refused. */
  openStaged(root: string): PuniCheckoutFiles;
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
export interface PuniSourceRange {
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

export interface PuniDocCommentLink {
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

export interface PuniCheckoutExports {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
}
