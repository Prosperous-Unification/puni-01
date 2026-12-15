import { type PuniScimRole, scimRoleOf } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivityActor,
  PuniGrantRepository,
  PuniLockPort,
  PuniSignInCounter,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import { endSignIns } from './ended-sign-ins';
import { PuniDeprovisionUndone } from './failures';
import { inOrder, isWithin, readGrantTrees, revokeGrants } from './linking-guard';

export interface PuniScimProjectionPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly grants: Omit<PuniGrantRepository, 'add' | 'byId'>;
  readonly signInCounter: Pick<PuniSignInCounter, 'raise' | 'recordEnd'>;
  readonly waysIn: Pick<PuniWaysInRepository, 'ofPerson' | 'remove' | 'removeLinkIntentsOf'>;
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
 * Makes the person's membership what the directory holds: the role its groups give, or, where it
 * holds them active no more, none. Then their sessions end and every sign-in of theirs under way,
 * and their grants in the organization are revoked, in the transaction of the directory's request,
 * so before its answer; an owner's membership is left as it is.
 */
export async function projectScimPerson(
  ports: PuniScimProjectionPorts,
  projection: PuniScimProjection,
): Promise<void> {
  const { organization, person, active, roles, by } = projection;
  if (!active) {
    await deprovision(ports, projection);
    return;
  }
  await ports.applyDirectoryRole({ organization, person, role: scimRoleOf(roles), by });
}
