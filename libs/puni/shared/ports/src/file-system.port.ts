export type PuniPathKind = 'file' | 'directory' | 'symlink' | 'other' | 'absent';

type PuniLinkHandling = 'follow' | 'no-follow';

export interface PuniDirectoryEntry {
  readonly name: string;
  readonly kind: Exclude<PuniPathKind, 'absent'>;
}

/** Every method that changes the file system throws on a relative path, changing nothing. */
export interface PuniFileSystem {
  readText(path: string): string;
  /** A missing path or one below a file is `absent`; any other failure, such as a loop, throws. */
  stat(path: string, links: PuniLinkHandling): PuniPathKind;
  exists(path: string): boolean;
  readLines(path: string): Iterable<string>;
  readModifiedTime(path: string): Date;
  homeDirectory(): string;
  readLink(path: string): string;
  list(path: string): readonly PuniDirectoryEntry[];
  /**
   * Atomic: a reader sees the old text or the new, never a part. With `mode`, the file has that
   * mode from its first byte, a replaced file too, as the new text is a new file renamed over it.
   */
  write(path: string, text: string, mode?: number): void;
  append(path: string, text: string): void;
  /** Freed by the host when its holder's process ends; throws when not had within ten seconds. */
  withLock<Value>(path: string, work: () => Value): Value;
  remove(path: string): void;
  writeNew(path: string, text: string): void;
  /** New directories use mode when supplied. An existing directory keeps its permissions. */
  makeDirectory(path: string, mode?: number): void;
  makeLink(path: string, target: string): void;
}
