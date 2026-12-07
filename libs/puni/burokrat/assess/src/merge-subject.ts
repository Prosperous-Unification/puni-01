/** `Merge pull request #N from owner/branch`, as GitHub writes it. */
const pullRequestMerge = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/u;

export function readMergeSubject(
  subject: string,
): { readonly pullRequest: number; readonly branch: string } | null {
  const match = pullRequestMerge.exec(subject);
  const [, number, branch] = match ?? [];
  if (number === undefined || branch === undefined) return null;
  return { pullRequest: Number(number), branch };
}
