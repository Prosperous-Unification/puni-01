import {
  decideScimUser,
  type PuniNamedRefusal,
  type PuniScimRole,
  scimRoleOf,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivityActor,
  PuniDomainClaimRepository,
  PuniGrantRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniSignInCounter,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import { endSignIns } from './ended-sign-ins';
import { PuniDeprovisionUndone } from './failures';
import { inOrder, isWithin, readGrantTrees, revokeGrants } from './linking-guard';
import { domainHoldersOf } from './scim-resolver';

export interface PuniScimProjectionPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly grants: Omit<PuniGrantRepository, 'add' | 'byId'>;
  readonly signInCounter: Pick<PuniSignInCounter, 'raise' | 'recordEnd'>;
  readonly waysIn: Pick<PuniWaysInRepository, 'ofPerson' | 'remove' | 'removeLinkIntentsOf'>;
  /** Who is a member already, so is not judged as one the directory brings. */
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  /** Whose domains a person the directory would make a member must be at. */
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  /** The membership path of a directory, which takes organization:<organization> first. */
  readonly applyDirectoryRole: (change: {
    readonly organization: string;
    readonly person: string;
    readonly role: PuniScimRole | undefined;
    readonly by: PuniActivityActor;
  }) => Promise<unknown>;
}

/** What a directory holds of a person of its organization, in the transaction of its request. */
export interface PuniScimProjection {
  readonly organization: string;
  readonly person: string;
  readonly active: boolean;
  /** Those the person's groups give. */
  readonly roles: readonly string[];
  /** The user name and every email address the directory holds of the person active. */
  readonly addresses: readonly string[];
  readonly by: PuniActivityActor;
}

async function grantsIn(ports: PuniScimProjectionPorts, person: string, organization: string) {
  const trees = await readGrantTrees(ports, person);
  return { ...trees, grants: trees.grants.filter((grant) => grant.organization === organization) };
}

async function deprovisionOnce(
  ports: PuniScimProjectionPorts,
  { organization, person, by }: PuniScimProjection,
): Promise<void> {
  const { locks, waysIn } = ports;
  await locks.lock(`organization:${organization}`);
  await locks.lock(`person:${person}`);
  const { sessions } = await waysIn.ofPerson(person);
  const before = await grantsIn(ports, person, organization);
  for (const session of inOrder(sessions)) await locks.lock(`session:${session}`);
  for (const root of before.roots) await locks.lock(`grant-tree:${root}`);
  const end = { person, among: 'everyone', marksVerified: false } as const;
  const signInNumber = await endSignIns(ports, end, async () => {
    const held = await grantsIn(ports, person, organization);
    if (!isWithin(held.roots, before.roots)) {
      throw new PuniDeprovisionUndone({ details: { because: 'more-to-lock' } });
    }
    await revokeGrants(ports, held);
    await waysIn.remove('sessions', sessions);
  });
  if (signInNumber === undefined) {
    throw new PuniDeprovisionUndone({ details: { because: 'person-missing' } });
  }
  await ports.applyDirectoryRole({ organization, person, role: undefined, by });
}

async function deprovision(ports: PuniScimProjectionPorts, projection: PuniScimProjection) {
  try {
    await ports.transactionRunner.run(() => deprovisionOnce(ports, projection));
    return;
  } catch (cause) {
    if (!(cause instanceof PuniDeprovisionUndone) || cause.details.because !== 'more-to-lock') {
      throw cause;
    }
  }
  await deprovision(ports, projection);
}

/**
 * Why the directory may not make the person a member: as `resolveScimUser` judges one it creates,
 * every address it holds must be at a verified domain of the organization. Asked under
 * organization:<id> of each person it holds active and who is no member, so of one the plugin
 * brings back by its own record too, re-created after a deletion or made active again, which it
 * answers without asking the resolver.
 */
function admissionRefusal(
  ports: PuniScimProjectionPorts,
  { organization, person, addresses }: PuniScimProjection,
): Promise<PuniNamedRefusal | undefined> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if ((await ports.memberships.byKey({ organization, person })) !== undefined) return undefined;
    const domainHolders = await domainHoldersOf(ports, addresses);
    const decision = decideScimUser({ organization, domainHolders, addressOwner: undefined });
    return decision.outcome === 'refused' ? decision : undefined;
  });
}

/**
 * Makes the person's membership what the directory holds: the role its groups give, or, where it
 * holds them active no more, none. Then their sessions end and every sign-in of theirs under way,
 * and their grants in the organization are revoked, in the transaction of the directory's request,
 * so before its answer; an owner's membership is left as it is. A person it would make a member is
 * judged first (`admissionRefusal`), and its refusal is answered with nothing changed.
 */
export async function projectScimPerson(
  ports: PuniScimProjectionPorts,
  projection: PuniScimProjection,
): Promise<PuniNamedRefusal | undefined> {
  const { organization, person, active, roles, by } = projection;
  if (!active) {
    await deprovision(ports, projection);
    return undefined;
  }
  const refusal = await admissionRefusal(ports, projection);
  if (refusal !== undefined) return refusal;
  await ports.applyDirectoryRole({ organization, person, role: scimRoleOf(roles), by });
  return undefined;
}
