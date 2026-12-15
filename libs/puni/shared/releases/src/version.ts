export interface PuniCommit {
  /** In full, as git prints it. */
  readonly id: string;
  /** The committer's date, which a rebase or a merge renews. */
  readonly committedAt: Date;
}

/** Such as `2026.12.14-a05afce5`. The day is UTC's, so every machine gives a commit one version. */
export function versionOf({ id, committedAt }: PuniCommit): string {
  const day = committedAt.toISOString().slice(0, 10).replaceAll('-', '.');
  return `${day}-${id.slice(0, 8)}`;
}
