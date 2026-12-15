import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { endedSignInRefusal, type PuniRequestOfPerson } from './ended-sign-ins';
import { PuniCleanupUndone, PuniPersonMissing } from './failures';
import {
  cleanNeverVerified,
  inOrder,
  isWithin,
  type PuniLinkingGuardPorts,
  readGrantTrees,
  readOrganizations,
  removeEarlierWaysIn,
  revokeGrants,
} from './linking-guard';

/** Begins with the locks of the organizations, so it rolls back, and frees them, to take more. */
async function endSignInsOnce(ports: PuniLinkingGuardPorts, person: string): Promise<void> {
  const { locks, people, signInCounter, waysIn } = ports;
  const organizations = await readOrganizations(ports, person, await readGrantTrees(ports, person));
  for (const organization of organizations) await locks.lock(`organization:${organization}`);
  await locks.lock(`person:${person}`);
  const isNeverVerified = (await people.byId(person))?.emailVerified === false;
  const { sessions } = await waysIn.ofPerson(person);
  // A never-verified account loses every grant; a verified one those made from its sessions.
  const { roots } = await readGrantTrees(ports, person, isNeverVerified ? undefined : sessions);
  for (const session of inOrder(sessions)) await locks.lock(`session:${session}`);
  for (const root of roots) await locks.lock(`grant-tree:${root}`);

  const signInNumber = await signInCounter.raise();
  const end = { person, signInNumber, among: 'never-verified', marksVerified: true } as const;
  if ((await signInCounter.recordEnd(end)) === 'recorded') {
    await removeEarlierWaysIn(
      ports,
      { person, keeps: 'password' },
      { organizations, roots, sessions },
    );
  } else {
    const everyone = { ...end, among: 'everyone', marksVerified: false } as const;
    if ((await signInCounter.recordEnd(everyone)) === 'unmatched') {
      throw new PuniPersonMissing({ details: { person } });
    }
    const trees = await readGrantTrees(ports, person, sessions);
    const joined = await readOrganizations(ports, person, await readGrantTrees(ports, person));
    if (!isWithin(joined, organizations) || !isWithin(trees.roots, roots)) {
      throw new PuniCleanupUndone({ details: { because: 'more-to-lock' } });
    }
    await revokeGrants(ports, trees);
  }
  await waysIn.removeLinkIntentsOf(person);
}

async function endSignInsOfReset(ports: PuniLinkingGuardPorts, person: string): Promise<void> {
  try {
    await ports.transactionRunner.run(() => endSignInsOnce(ports, person));
    return;
  } catch (cause) {
    if (!(cause instanceof PuniCleanupUndone) || cause.details.because !== 'more-to-lock') {
      throw cause;
    }
  }
  await endSignInsOfReset(ports, person);
}

/**
 * Resets the person's password by `writePassword`, the plugin's endpoint, which joins the
 * transaction this begins and there spends the mailed token, deletes the sessions and writes the
 * password. Before it, under the locks, the sign-ins that began earlier are ended and the grants made
 * from the sessions revoked. The mailed token proves the address, so a never-verified account is
 * marked verified in the same write and loses every way in but the password. A token that is spent
 * or wrong rolls all of it back.
 */
export async function resetPassword<Answer>(
  ports: PuniLinkingGuardPorts,
  { person }: { readonly person: string },
  writePassword: () => Promise<Answer>,
): Promise<Answer> {
  return ports.transactionRunner.run(async () => {
    await endSignInsOfReset(ports, person);
    return writePassword();
  });
}

/**
 * Proves the person's address, as a mailed link checked by `checkToken` does, for a request that has
 * proven the password. A never-verified account keeps the password and loses every other way in;
 * the request is refused where the person's sign-ins ended after it began. A token `checkToken`
 * rejects rolls all of it back.
 */
export async function verifyAddress(
  ports: PuniLinkingGuardPorts,
  { person, signInNumber }: PuniRequestOfPerson,
  checkToken: () => Promise<unknown>,
): Promise<{ readonly outcome: 'verified' } | { readonly refusal: PuniNamedErrorBody }> {
  return ports.transactionRunner.run(async () => {
    const request = { person, keeps: 'password', marksVerified: true } as const;
    const cleanup = await cleanNeverVerified(ports, { ...request, begunWith: { signInNumber } });
    if (cleanup.outcome === 'refused') return { refusal: cleanup.refusal };
    await checkToken();
    return { outcome: 'verified' };
  });
}

/**
 * Why a password change, about to write, may not: the person's sign-ins ended after it began. It
 * holds the person until the running transaction ends, so a reset under way commits first.
 */
export function passwordChangeRefusal(
  ports: Pick<PuniLinkingGuardPorts, 'transactionRunner' | 'locks' | 'signInCounter'>,
  request: PuniRequestOfPerson,
): Promise<PuniNamedErrorBody | undefined> {
  return ports.transactionRunner.run(() => endedSignInRefusal(ports, request));
}
