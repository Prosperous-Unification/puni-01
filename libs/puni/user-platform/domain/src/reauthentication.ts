/** How long after its person proved themself again a session may start a link or approve a device. */
const reauthenticationWindowMs = 10 * 60_000;

/** A time ahead of `now` counts as none, since no proof is made in the future. */
export function isJustReauthenticated(reauthenticatedAt: Date | undefined, now: Date): boolean {
  if (reauthenticatedAt === undefined) return false;
  const age = now.getTime() - reauthenticatedAt.getTime();
  return age >= 0 && age <= reauthenticationWindowMs;
}
