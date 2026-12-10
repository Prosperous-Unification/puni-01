/** A working tree's digest over a commit, and its tree as a snapshot commit under a review run's ref. */
export interface PuniWorkingTreeDigest {
  read(root: string, commit: string): string;
  capture(
    root: string,
    commit: string,
    start: { readonly runId: string; readonly nonce: string },
  ): { readonly digest: string; readonly snapshotCommit: string };
  publish(root: string, ref: string, snapshotCommit: string): void;
  replay(
    directory: string,
    commit: string,
    snapshot: { readonly ref: string; readonly digest: string },
  ): void;
  holds(root: string, ref: string, path: string): boolean;
  release(root: string, ref: string, snapshotCommit: string): void;
}
