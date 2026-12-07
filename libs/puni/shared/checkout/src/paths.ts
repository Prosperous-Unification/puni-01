export function leavesRoot(path: string): boolean {
  return path === '..' || path.startsWith('../');
}

/** Parenthesised, so a finding in the message reads as no file of the commit. */
export const commitMessagePath = '(commit message)';
