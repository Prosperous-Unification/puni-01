import {
  organizationEventOf,
  type PuniNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniFeedEvents,
  PuniGrantRepository,
  PuniMembershipRepository,
  PuniPersonRepository,
  PuniSignInCounter,
  PuniSsoConnectionRepository,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import {
  endedSignInRefusal,
  endSignIns,
  type PuniRequestOfPerson,
  type PuniWrittenWayInPorts,
} from './ended-sign-ins';
import { PuniCleanupUndone, PuniFeedTopicUnnamed, PuniGrantNotRevoked } from './failures';

export interface PuniLinkingGuardPorts extends PuniWrittenWayInPorts {
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'ofPerson'>;
  readonly grants: Omit<PuniGrantRepository, 'add' | 'byId'>;
  readonly signInCounter: PuniSignInCounter;
  readonly waysIn: PuniWaysInRepository;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'idsOfOrganization'>;
  readonly feedEvents: PuniFeedEvents;
}

/**
 * Tells the organization that a member's linked state changed, which an admin's view of its rollout
 * shows; appended last in the transaction, after every lock.
 */
export function queueLinkedState(
  { feedEvents }: { readonly feedEvents: PuniFeedEvents },
  { organization, person }: { readonly organization: string; readonly person: string },
): Promise<void> {
  const body = { kind: 'linked-state-changed', payload: { person } } as const;
  const { value: event, problem } = organizationEventOf(organization, body);
  if (event === undefined) throw new PuniFeedTopicUnnamed({ details: { organization, problem } });
  return feedEvents.queue(event);
}

export interface PuniCleanupRequest {
  readonly person: string;
  readonly keeps: 'nothing' | 'password';
  /** Whether what asks for the cleanup has itself proven the person's address. */
  readonly marksVerified: boolean;
  /** Has the cleanup refused, once it holds the person, where their sign-ins ended since. */
  readonly begunWith?: Pick<PuniRequestOfPerson, 'signInNumber'>;
  /** Those the caller goes on to write in, taken in order with the person's own. */
  readonly alsoLocks?: { readonly organizations: readonly string[] };
}

/** `cleaned` too where nothing was left to remove. */
type PuniCleanup =
  | { readonly outcome: 'cleaned'; readonly signInNumber: number }
  | { readonly outcome: 'already-verified' }
  | { readonly outcome: 'refused'; readonly refusal: PuniNamedErrorBody };

/** The social providers whose proof of an address joins the account that has it. */
const joiningProviders: readonly string[] = ['google', 'github', 'microsoft'];

export const inOrder = (ids: Iterable<string>) => [...new Set(ids)].sort();

/**
 * The person's active grants, or those of them made from a session `madeFrom` names, and every
 * active one below them, with the roots of their trees.
 */
export async function readGrantTrees(
  { grants }: Pick<PuniLinkingGuardPorts, 'grants'>,
  person: string,
  madeFrom?: readonly string[],
) {
  const found = new Map<string, PuniGrant>();
  const ofPerson = await grants.activeOfPerson(person);
  let next =
    madeFrom === undefined
      ? ofPerson
      : ofPerson.filter(({ session }) => session !== undefined && madeFrom.includes(session));
  while (next.length > 0) {
    for (const grant of next) found.set(grant.id, grant);
    const children = await grants.activeChildrenOf(next.map(({ id }) => id));
    next = children.filter(({ id }) => !found.has(id));
  }
  const roots: string[] = [];
  for (const { id, depth } of found.values()) {
    const ancestors = depth === 0 ? [] : await grants.ancestorsOf(id);
    roots.push(ancestors.at(-1)?.id ?? id);
  }
  return { grants: [...found.values()], roots: inOrder(roots) };
}

type GrantTrees = Awaited<ReturnType<typeof readGrantTrees>>;

/** Each organization the person is a member of or holds one of `grants` in. */
export async function readOrganizations(
  { memberships }: Pick<PuniLinkingGuardPorts, 'memberships'>,
  person: string,
  { grants }: GrantTrees,
): Promise<readonly string[]> {
  const joined = await memberships.ofPerson(person);
  return inOrder([...joined, ...grants].map(({ organization }) => organization));
}

export async function revokeGrants(
  { grants }: Pick<PuniLinkingGuardPorts, 'grants'>,
  trees: Pick<GrantTrees, 'grants'>,
): Promise<void> {
  for (const grant of trees.grants) {
    const revoked = { ...grant, state: 'revoked', version: grant.version + 1 } as const;
    if ((await grants.replace(revoked)) === 'stale') {
      throw new PuniGrantNotRevoked({ details: { grant: grant.id } });
    }
  }
}

/** Tells each organization the person is a member of whose connection one of `removed` was. */
async function queueUnlinkedStates(
  ports: PuniLinkingGuardPorts,
  person: string,
  removed: readonly { readonly provider: string }[],
): Promise<void> {
  const providers = new Set(removed.map(({ provider }) => provider));
  if (providers.size === 0) return;
  const joined = inOrder((await ports.memberships.ofPerson(person)).map((one) => one.organization));
  for (const organization of joined) {
    const connections = await ports.ssoConnections.idsOfOrganization(organization);
    if (connections.some((id) => providers.has(id))) {
      await queueLinkedState(ports, { organization, person });
    }
  }
}

/** The keys a cleanup holds, beside the person's. */
export interface PuniHeldKeys {
  readonly organizations: readonly string[];
  readonly roots: readonly string[];
  readonly sessions: readonly string[];
}

export const isWithin = (found: readonly string[], held: readonly string[]) =>
  found.every((key) => held.includes(key));

/**
 * Revokes all of the person's grants and removes their passkeys, sessions and accounts but, where
 * it `keeps` it, their password. It reads them again under the locks `held`, and rolls back where
 * one came that it holds no lock of.
 */
export async function removeEarlierWaysIn(
  ports: PuniLinkingGuardPorts,
  { person, keeps }: Pick<PuniCleanupRequest, 'person' | 'keeps'>,
  held: PuniHeldKeys,
): Promise<void> {
  const { waysIn } = ports;
  const trees = await readGrantTrees(ports, person);
  const joined = await readOrganizations(ports, person, trees);
  // A session written after this read is taken back by its own request, which waits for the person.
  const { accounts, passkeys, sessions } = await waysIn.ofPerson(person);
  const isHeld =
    isWithin(joined, held.organizations) &&
    isWithin(trees.roots, held.roots) &&
    isWithin(sessions, held.sessions);
  if (!isHeld) throw new PuniCleanupUndone({ details: { because: 'more-to-lock' } });
  await revokeGrants(ports, trees);
  const removed = accounts.filter(
    ({ provider }) => keeps === 'nothing' || provider !== 'credential',
  );
  await waysIn.remove('passkeys', passkeys);
  await waysIn.remove(
    'accounts',
    removed.map(({ id }) => id),
  );
  await waysIn.remove('sessions', sessions);
  await queueUnlinkedStates(ports, person, removed);
}

/** Begins with the locks of the organizations, so it rolls back, and frees them, to take more. */
async function cleanOnce(
  ports: PuniLinkingGuardPorts,
  { person, keeps, marksVerified, begunWith, alsoLocks }: PuniCleanupRequest,
): Promise<PuniCleanup> {
  const { locks, people, signInCounter, waysIn } = ports;
  const joined = await readOrganizations(ports, person, await readGrantTrees(ports, person));
  const organizations = inOrder([...joined, ...(alsoLocks?.organizations ?? [])]);
  for (const organization of organizations) await locks.lock(`organization:${organization}`);
  await locks.lock(`person:${person}`);
  const refusal = begunWith && (await endedSignInRefusal(ports, { person, ...begunWith }));
  if (refusal !== undefined) return { outcome: 'refused', refusal };

  if ((await people.byId(person))?.emailVerified !== false) return { outcome: 'already-verified' };
  const before = { ...(await waysIn.ofPerson(person)), ...(await readGrantTrees(ports, person)) };
  const isEmpty = [
    before.accounts,
    before.passkeys,
    before.sessions,
    before.linkIntents,
    before.grants,
  ].every(({ length }) => length === 0);
  if (isEmpty && !marksVerified) {
    return { outcome: 'cleaned', signInNumber: await signInCounter.read() };
  }
  for (const session of inOrder(before.sessions)) await locks.lock(`session:${session}`);
  for (const root of before.roots) await locks.lock(`grant-tree:${root}`);

  const held = { organizations, roots: before.roots, sessions: before.sessions };
  const signInNumber = await endSignIns(
    ports,
    { person, among: 'never-verified', marksVerified },
    () => removeEarlierWaysIn(ports, { person, keeps }, held),
  );
  if (signInNumber === undefined) {
    throw new PuniCleanupUndone({ details: { because: 'already-verified' } });
  }
  return { outcome: 'cleaned', signInNumber };
}

/**
 * Removes every way in that was made to an account before anybody proved its address, and ends the
 * sign-ins under way there. Of a verified account it removes nothing: a verification that commits
 * first is found by the one conditional write that all removals come after.
 *
 * In a running transaction it is part of it. The request that asks for it goes on with the number it
 * returns, since what it goes on with has just proven the address.
 */
export async function cleanNeverVerified(
  ports: PuniLinkingGuardPorts,
  request: PuniCleanupRequest,
): Promise<PuniCleanup> {
  try {
    return await ports.transactionRunner.run(() => cleanOnce(ports, request));
  } catch (cause) {
    if (!(cause instanceof PuniCleanupUndone)) throw cause;
    if (cause.details.because === 'already-verified') return { outcome: 'already-verified' };
  }
  return cleanNeverVerified(ports, request);
}

/**
 * Judges a social sign-in that is about to be linked to an account that was there before it. Whoever
 * made an account without proving its address may still hold a password or a session there, so before
 * the person who did prove it joins, all of that goes, in a transaction that commits before the link
 * is written. A verified account loses nothing, and refuses a link whose request began before its
 * sign-ins were last ended.
 *
 * Returns the number the request goes on with, or why there is no link; where the cleanup fails it
 * rejects, and nothing may be linked then either.
 */
export function linkingGuardHook(ports: PuniLinkingGuardPorts) {
  return async ({
    provider,
    ...request
  }: PuniRequestOfPerson & { readonly provider: string }): Promise<
    { readonly signInNumber: number | undefined } | { readonly refusal: PuniNamedErrorBody }
  > => {
    if (!joiningProviders.includes(provider)) {
      const reason = `an account has this address already, which a sign-in by ${provider} does not join: sign in to it the old way`;
      return { refusal: { error: 'social-account-not-linked', error_description: reason } };
    }
    const { person, signInNumber } = request;
    if ((await ports.people.byId(person))?.emailVerified === false) {
      const asked = { person, keeps: 'nothing', marksVerified: false } as const;
      const cleanup = await cleanNeverVerified(ports, asked);
      if (cleanup.outcome === 'cleaned') return { signInNumber: cleanup.signInNumber };
    }
    const refusal = await ports.transactionRunner.run(() => endedSignInRefusal(ports, request));
    return refusal === undefined ? { signInNumber } : { refusal };
  };
}
