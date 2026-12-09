export function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function isMissingPath(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    'code' in cause &&
    (cause.code === 'ENOENT' || cause.code === 'ENOTDIR')
  );
}

/**
 * Whatever its outcome: for a queue whose turn waits on the last, whose caller hears its failure,
 * or a best-effort call whose failure changes nothing.
 */
export async function settled(promise: Promise<unknown>): Promise<void> {
  await Promise.allSettled([promise]);
}
