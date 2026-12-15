import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { emailDomainOf } from '@puni-monorepo/user-platform-domain';
import type {
  PuniLinkedMethod,
  PuniLinkedMethodRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniRolloutRepository,
  PuniSignInCounter,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import { endSignIns } from './ended-sign-ins';
import { PuniUnlinkUndone } from './failures';
import { inOrder, isWithin } from './linking-guard';
import { accountChangeRefusal, type PuniAccountChangePorts } from './session-stamp';

export interface PuniUnlinkPorts extends PuniAccountChangePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'ofPerson'>;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'>;
  readonly rollouts: PuniRolloutRepository;
  readonly linkedMethods: PuniLinkedMethodRepository;
  readonly signInCounter: Pick<PuniSignInCounter, 'raise' | 'recordEnd'>;
  readonly waysIn: Pick<PuniWaysInRepository, 'remove' | 'removeLinkIntentsOf'>;
}

export interface PuniUnlinkRequest {
  readonly person: string;
  readonly session: string;
  readonly method: string;
}

type PuniUnlinked =
  { readonly endedSessions: readonly string[] } | { readonly refusal: PuniNamedErrorBody };

const methodNotFound: PuniNamedErrorBody = {
  error: 'method-not-found',
  error_description: 'the account has no such sign-in method',
};

async function readOrganizations(ports: PuniUnlinkPorts, person: string) {
  const joined = inOrder((await ports.memberships.ofPerson(person)).map((one) => one.organization));
  const domain = emailDomainOf((await ports.people.byId(person))?.email ?? '');
  const holder =
    domain === undefined
      ? undefined
      : (await ports.domainClaims.verifiedClaimOf(domain))?.organization;
  return { joined, holder, all: inOrder([...joined, ...(holder === undefined ? [] : [holder])]) };
}

type Organizations = Awaited<ReturnType<typeof readOrganizations>>;

async function enforcedConnectionsOf(ports: PuniUnlinkPorts, organization: string) {
  if ((await ports.rollouts.stateOf(organization)) !== 'enforced') return [];
  return ports.ssoConnections.idsOfOrganization(organization);
}

/** Keeps the last identity a member is let into an enforcing organization by, or of each connection of one at their domain. */
async function keptMethodRefusal(
  ports: PuniUnlinkPorts,
  unlinked: PuniLinkedMethod,
  { joined, holder }: Organizations,
  remaining: readonly PuniLinkedMethod[],
): Promise<PuniNamedErrorBody | undefined> {
  if (remaining.length === 0) {
    return {
      error: 'last-method',
      error_description: 'keep one way to sign in: add another first',
    };
  }
  for (const organization of joined) {
    const connections = await enforcedConnectionsOf(ports, organization);
    const isLastWayIn = !remaining.some(({ provider }) => connections.includes(provider));
    if (connections.includes(unlinked.provider) && isLastWayIn) {
      const reason = `organization ${organization} lets its members in only through its identity provider, and this is your only identity there`;
      return { error: 'sso-identity-required', error_description: reason };
    }
  }
  const connections = holder === undefined ? [] : await enforcedConnectionsOf(ports, holder);
  const isLastOfConnection = !remaining.some(({ provider }) => provider === unlinked.provider);
  if (connections.includes(unlinked.provider) && isLastOfConnection) {
    const reason = `organization ${String(holder)} holds the domain of your address and lets you in only through its identity provider, so you keep your last identity of each of its connections`;
    return { error: 'sso-identity-required', error_description: reason };
  }
  return undefined;
}

async function unlinkOnce(
  ports: PuniUnlinkPorts,
  { person, session, method }: PuniUnlinkRequest,
): Promise<PuniUnlinked> {
  const { locks, linkedMethods, waysIn } = ports;
  const found = await readOrganizations(ports, person);
  for (const organization of found.all) await locks.lock(`organization:${organization}`);
  await locks.lock(`person:${person}`);
  const held = await readOrganizations(ports, person);
  if (!isWithin(held.all, found.all)) {
    throw new PuniUnlinkUndone({ details: { because: 'more-to-lock' } });
  }
  const refusal = await accountChangeRefusal(ports, session);
  if (refusal !== undefined) return { refusal };
  const unlinked = (await linkedMethods.ofPerson(person)).find(({ id }) => id === method);
  if (unlinked === undefined) return { refusal: methodNotFound };
  // A session written after this read is taken back by its own request, which waits for the person.
  const sessions = inOrder(await linkedMethods.sessionsMadeBy(person, unlinked));
  for (const ended of sessions) await locks.lock(`session:${ended}`);

  const end = { person, among: 'everyone', marksVerified: false } as const;
  const signInNumber = await endSignIns(ports, end, async () => {
    const remaining = (await linkedMethods.ofPerson(person)).filter(({ id }) => id !== method);
    const kept = await keptMethodRefusal(ports, unlinked, held, remaining);
    if (kept !== undefined) {
      throw new PuniUnlinkUndone({ details: { because: 'refused', refusal: kept } });
    }
    await waysIn.remove('accounts', [method]);
    await waysIn.remove('sessions', sessions);
  });
  if (signInNumber === undefined) {
    throw new PuniUnlinkUndone({ details: { because: 'person-missing' } });
  }
  return { endedSessions: sessions };
}

/**
 * Unlinks one of the person's sign-in methods but the last, ending the sessions it made and every
 * sign-in of theirs under way, which so writes no session after it. Two unlinks of one person wait
 * at the person, and count the methods only once they hold the sign-in counter too.
 */
export async function unlinkMethod(
  ports: PuniUnlinkPorts,
  request: PuniUnlinkRequest,
): Promise<PuniUnlinked> {
  try {
    return await ports.transactionRunner.run(() => unlinkOnce(ports, request));
  } catch (cause) {
    if (!(cause instanceof PuniUnlinkUndone) || cause.details.because === 'person-missing') {
      throw cause;
    }
    if (cause.details.because === 'refused') return { refusal: cause.details.refusal };
  }
  return unlinkMethod(ports, request);
}
