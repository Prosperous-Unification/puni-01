export interface PuniWorkingTreeDigest {
  read(root: string, commit: string): string;
}
