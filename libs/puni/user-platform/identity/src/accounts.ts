import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { emailDomainOf } from '@puni-monorepo/user-platform-domain';
import type {
  PuniChallengeVerifier,
  PuniDomainClaimRepository,
} from '@puni-monorepo/user-platform-ports';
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

/** A proof of an address that marks a never-verified account verified joins by the join policy. */
export interface PuniAddressProofPorts extends PuniLinkingGuardPorts {
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  /** Under organization:<organization>, which the caller took before the person. */
  readonly applyJoinPolicy: (join: {
    readonly person: string;
    readonly organization: string;
  }) => Promise<unknown>;
}

async function domainHolderOf(ports: PuniAddressProofPorts, person: string) {
  const email = (await ports.people.byId(person))?.email;
  const domain = email === undefined ? undefined : emailDomainOf(email);
  return domain && (await ports.domainClaims.verifiedClaimOf(domain))?.organization;
}

/** Those of the person's memberships and grants, with the holder of their address's domain. */
async function readOrganizationsToLock(ports: PuniAddressProofPorts, person: string) {
  const holder = await domainHolderOf(ports, person);
  const joined = await readOrganizations(ports, person, await readGrantTrees(ports, person));
  return { holder, organizations: inOrder([...joined, ...(holder === undefined ? [] : [holder])]) };
}

/** Begins with the locks of the organizations, so it rolls back, and frees them, to take more. */
async function endSignInsOnce(ports: PuniAddressProofPorts, person: string): Promise<void> {
  const { locks, people, signInCounter, waysIn } = ports;
  const { holder, organizations } = await readOrganizationsToLock(ports, person);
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
    // Only where this write marked the account verified.
    if (holder !== undefined) await ports.applyJoinPolicy({ person, organization: holder });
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

async function endSignInsOfReset(ports: PuniAddressProofPorts, person: string): Promise<void> {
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
 * marked verified in the same write, loses every way in but the password, and joins by the join
 * policy of its domain's holder, locked with its other organizations. A token that is spent or wrong
 * rolls all of it back.
 */
export async function resetPassword<Answer>(
  ports: PuniAddressProofPorts,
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
 * proven the password. A never-verified account keeps the password, loses every other way in and
 * joins by the join policy, as at a reset; the request is refused where the person's sign-ins ended
 * after it began. A token `checkToken` rejects rolls all of it back.
 */
export async function verifyAddress(
  ports: PuniAddressProofPorts,
  { person, signInNumber }: PuniRequestOfPerson,
  checkToken: () => Promise<unknown>,
): Promise<{ readonly outcome: 'verified' } | { readonly refusal: PuniNamedErrorBody }> {
  return ports.transactionRunner.run(async () => {
    // The holder in order with the person's organizations, which the cleanup then holds already.
    const { holder, organizations } = await readOrganizationsToLock(ports, person);
    for (const organization of organizations) {
      await ports.locks.lock(`organization:${organization}`);
    }
    const request = { person, keeps: 'password', marksVerified: true } as const;
    const cleanup = await cleanNeverVerified(ports, { ...request, begunWith: { signInNumber } });
    if (cleanup.outcome === 'refused') return { refusal: cleanup.refusal };
    // `cleaned` only where its conditional write marked the account verified.
    if (cleanup.outcome === 'cleaned' && holder !== undefined) {
      await ports.applyJoinPolicy({ person, organization: holder });
    }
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

/**
 * Why an email sign-up may not go on, by the challenge `token` it carries from `ip`. Social and SSO
 * sign-ups ask none, since the provider has met the person.
 */
export async function signUpChallengeRefusal(
  { challengeVerifier }: { readonly challengeVerifier: PuniChallengeVerifier },
  { token, ip }: { readonly token: string | undefined; readonly ip: string },
): Promise<PuniNamedErrorBody | undefined> {
  if (token === undefined || token === '') {
    return {
      error: 'challenge-required',
      error_description: 'an email sign-up needs the token of a passed challenge',
    };
  }
  const verdict = await challengeVerifier.verify(token, ip);
  return verdict.outcome === 'passed'
    ? undefined
    : { error: 'challenge-refused', error_description: verdict.reason };
}
