import type { PuniNamedErrorBody, PuniRolloutBody } from '@puni-monorepo/user-platform-contracts';
import {
  enforcementRefusalReason,
  isOwnerPasskeyLost,
  mayManageSso,
  type PuniEnforcementRefusalReason,
  type PuniGrant,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniRecoveryRepository,
  PuniRollout,
  PuniRolloutRepository,
  PuniRolloutSettingRepository,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import { enforcingClaimOf, type PuniEnforcementScopePorts } from './enforcement-scope';
import { PuniOwnedOrganizationsUnsettled } from './failures';
import { accountChangeRefusal, type PuniAccountChangePorts } from './session-stamp';

/** What tells whether a session was signed in through one of an organization's connections. */
interface PuniSsoSessionPorts {
  readonly clock: PuniClock;
  readonly sessions: PuniSessionRepository;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'>;
  readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'>;
}

/** What finds whether a person's address is at a domain of an organization that enforces SSO. */
type PuniEnforcedPersonPorts = PuniSsoSessionPorts &
  PuniEnforcementScopePorts & { readonly people: Pick<PuniPersonRepository, 'byId'> };

export interface PuniSettingsAdmissionPorts extends PuniSsoSessionPorts {
  readonly recoveries: Pick<PuniRecoveryRepository, 'openOf'>;
}

export interface PuniEnforcementPorts extends PuniSettingsAdmissionPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey' | 'ofOrganization'>;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'byId' | 'idsOfOrganization' | 'settingsOf'
  >;
  readonly waysIn: Pick<PuniWaysInRepository, 'ofPerson'>;
  readonly rolloutSettings: Pick<PuniRolloutSettingRepository, 'byOrganization' | 'save'>;
  readonly grants: Pick<PuniOrganizationGrantRepository, 'activeOfOrganization'>;
  /** Revokes each of `roots` and every active grant below them, as a membership change does. */
  readonly revokeGrants: (roots: readonly PuniGrant[]) => Promise<void>;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
}

interface PuniEnforcementActor {
  readonly organization: string;
  readonly person: string;
  readonly session: string;
}

type PuniRefused = { readonly refusal: PuniNamedErrorBody };

type PuniRefusalName =
  | PuniEnforcementRefusalReason
  | 'not-permitted'
  | 'sso-required'
  | 'sso-session-required'
  | 'passkey-not-found'
  | 'last-owner-passkey';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'only an owner or admin of the organization turns enforcement on or off',
  'rollout-not-available':
    'SSO goes from off to available first, so that members link their identities before it is enforced',
  'sso-connection-not-active':
    'the organization has no connection whose domain it has verified, so nobody could sign in',
  'sso-sign-in-required':
    "turn enforcement on from a session you signed in to through one of the organization's connections, with your own linked identity",
  'owner-passkey-required':
    "an owner of the organization adds a passkey first: it is the owner's way back in if the identity provider is lost",
  'sso-session-required':
    "under enforced SSO this needs a session signed in through the organization's identity provider",
  'passkey-not-found': 'your account has no such passkey',
  'sso-required':
    'an organization that enforces SSO holds your account, so you sign in through its identity provider, not by a passkey',
  'last-owner-passkey':
    "under enforced SSO an owner's passkey is the organization's way back in: another owner adds one first",
};

const refuse = (name: PuniRefusalName): PuniRefused => ({
  refusal: { error: name, error_description: refusals[name] },
});

/** How many times a passkey's deletion locks its person's organizations before it gives up. */
const deletionAttempts = 3;

function bodyOf(organization: string, rollout: PuniRollout | undefined): PuniRolloutBody {
  return {
    organization,
    state: rollout?.state ?? 'off',
    ...(rollout?.graceDate && { graceDate: rollout.graceDate.toISOString() }),
  };
}

/** The connection of the organization that made the session, while it lives. */
async function signInConnectionOf(
  { clock, sessions, ssoConnections }: PuniSsoSessionPorts,
  { session, organization }: { readonly session: string; readonly organization: string },
): Promise<string | undefined> {
  const found = await sessions.byId(session);
  if (found?.ssoConnection === undefined || found.expiresAt <= clock.now()) return undefined;
  const connections = await ssoConnections.idsOfOrganization(organization);
  return connections.includes(found.ssoConnection) ? found.ssoConnection : undefined;
}

/**
 * Why the session may not change the organization's SSO connections or turn enforcement off: while
 * it enforces SSO, only a session signed in through one of its connections may, or one in an
 * owner's open recovery. Its caller holds organization:<id>.
 */
export async function enforcedSettingsRefusal(
  ports: PuniSettingsAdmissionPorts,
  asked: { readonly session: string | undefined; readonly organization: string },
): Promise<PuniNamedErrorBody | undefined> {
  const { session, organization } = asked;
  if ((await ports.rollouts.stateOf(organization)) !== 'enforced') return undefined;
  if (session === undefined) return refuse('sso-session-required').refusal;
  if ((await signInConnectionOf(ports, { session, organization })) !== undefined) return undefined;
  const at = ports.clock.now();
  const recovery = await ports.recoveries.openOf({ organization, session, at });
  return recovery === undefined ? refuse('sso-session-required').refusal : undefined;
}

/**
 * Why the session may take no self grant in the organization by enforcement: one that enforces SSO
 * admits only sessions signed in through its connections, and a person whose address is at an
 * enforcing organization's domain gets one nowhere from a session no identity provider made.
 */
export async function enforcedSelectionRefusal(
  ports: PuniEnforcedPersonPorts,
  asked: { readonly session: string; readonly organization: string },
): Promise<PuniNamedErrorBody | undefined> {
  const state = await ports.rollouts.stateOf(asked.organization);
  if (state === 'enforced' && (await signInConnectionOf(ports, asked)) === undefined) {
    return refuse('sso-session-required').refusal;
  }
  const found = await ports.sessions.byId(asked.session);
  if (found === undefined || found.ssoConnection !== undefined) return undefined;
  const email = (await ports.people.byId(found.person))?.email;
  const claim = email === undefined ? undefined : await enforcingClaimOf(ports, email);
  return claim === undefined ? undefined : refuse('sso-session-required').refusal;
}

type PuniHeldToSsoPorts = PuniEnforcementScopePorts & {
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'ofPerson'>;
};

/**
 * The organizations that enforce SSO on the person: those they are a member of, and the one at
 * whose verified domain their address is. The one rule of whom a passkey neither enrols outside an
 * SSO session nor signs in.
 */
async function enforcingOrganizationsOf(
  ports: PuniHeldToSsoPorts,
  person: string,
): Promise<readonly string[]> {
  const enforcing = new Set<string>();
  for (const { organization } of await ports.memberships.ofPerson(person)) {
    if ((await ports.rollouts.stateOf(organization)) === 'enforced') enforcing.add(organization);
  }
  const email = (await ports.people.byId(person))?.email;
  const claim = email === undefined ? undefined : await enforcingClaimOf(ports, email);
  if (claim !== undefined) enforcing.add(claim.organization);
  return [...enforcing];
}

/**
 * Why the session may add no passkey: a person of an organization that enforces SSO adds one only
 * from a session signed in through one of its connections, since a passkey opens its recovery.
 */
export async function passkeyEnrolmentRefusal(
  ports: PuniHeldToSsoPorts & PuniSsoSessionPorts,
  { person, session }: { readonly person: string; readonly session: string },
): Promise<PuniNamedErrorBody | undefined> {
  const enforcing = await enforcingOrganizationsOf(ports, person);
  if (enforcing.length === 0) return undefined;
  for (const organization of enforcing) {
    if ((await signInConnectionOf(ports, { session, organization })) !== undefined)
      return undefined;
  }
  return refuse('sso-session-required').refusal;
}

/**
 * Why a passkey may not sign the person in as its first factor: an organization enforces SSO on
 * them, by their membership or their address, as it does on a passkey's enrolment. An owner's
 * recovery is no such sign-in.
 */
export async function firstFactorPasskeyRefusal(
  ports: PuniHeldToSsoPorts,
  person: string,
): Promise<PuniNamedErrorBody | undefined> {
  return (await enforcingOrganizationsOf(ports, person)).length === 0
    ? undefined
    : refuse('sso-required').refusal;
}

async function isManager(
  { memberships }: Pick<PuniEnforcementPorts, 'memberships'>,
  { organization, person }: Pick<PuniEnforcementActor, 'organization' | 'person'>,
): Promise<boolean> {
  return mayManageSso((await memberships.byKey({ organization, person }))?.role);
}

interface PuniOwnerPasskeyPorts {
  readonly memberships: Pick<PuniMembershipRepository, 'ofOrganization'>;
  readonly waysIn: Pick<PuniWaysInRepository, 'ofPerson'>;
}

/** How many of the organization's owners have a passkey, `passkey` of `person`, or all theirs, aside. */
async function ownersWithPasskeys(
  ports: PuniOwnerPasskeyPorts,
  organization: string,
  without?: { readonly person: string; readonly passkey?: string },
): Promise<number> {
  let count = 0;
  for (const { person, role } of await ports.memberships.ofOrganization(organization)) {
    if (role !== 'owner' || (person === without?.person && without.passkey === undefined)) continue;
    const { passkeys } = await ports.waysIn.ofPerson(person);
    const kept =
      person === without?.person ? passkeys.filter((id) => id !== without.passkey) : passkeys;
    if (kept.length > 0) count += 1;
  }
  return count;
}

/** Why `person` stays an owner: under enforcement no other owner has a passkey. Asked under organization:<id>. */
export async function ownerPasskeyLossRefusal(
  ports: PuniOwnerPasskeyPorts & { readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'> },
  { organization, person }: { readonly organization: string; readonly person: string },
): Promise<PuniNamedErrorBody | undefined> {
  const state = await ports.rollouts.stateOf(organization);
  if (state !== 'enforced') return undefined;
  const left = await ownersWithPasskeys(ports, organization, { person });
  return isOwnerPasskeyLost({ state, ownersWithPasskeysLeft: left })
    ? refuse('last-owner-passkey').refusal
    : undefined;
}

/** The organization's active grants not backed by a sign-in through one of `connections`. */
async function unbackedGrantsOf(
  ports: Pick<PuniEnforcementPorts, 'grants' | 'sessions'>,
  organization: string,
  connections: readonly string[],
): Promise<readonly PuniGrant[]> {
  const unbacked: PuniGrant[] = [];
  for (const grant of await ports.grants.activeOfOrganization(organization)) {
    // A delegation names the session it was made from; one whose session is gone is not backed.
    const session =
      grant.session === undefined ? undefined : await ports.sessions.byId(grant.session);
    const connection = grant.ssoConnection ?? session?.ssoConnection;
    if (connection === undefined || !connections.includes(connection)) unbacked.push(grant);
  }
  return unbacked;
}

/**
 * Enforces SSO in the organization, under organization:<id>, which a selection, a membership change,
 * a passkey's deletion and a connection's deletion take before they read. It is refused by name, in
 * this order, unless the asker is an owner or admin, SSO is available, a connection's domain is
 * verified, the asker's own session was signed in through such a connection, and an owner has a
 * passkey. In the same transaction it revokes every self grant and delegation of the organization
 * that no sign-in through one of its connections backs, with all below them, and logs the change.
 */
export function turnOnEnforcement(
  ports: PuniEnforcementPorts,
  actor: PuniEnforcementActor,
): Promise<{ readonly rollout: PuniRolloutBody } | PuniRefused> {
  const { organization, person, session } = actor;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!(await isManager(ports, actor))) return refuse('not-permitted');
    const stored = await ports.rolloutSettings.byOrganization(organization);
    if (stored?.state === 'enforced') return { rollout: bodyOf(organization, stored) };
    const connections = await ports.ssoConnections.idsOfOrganization(organization);
    const active: string[] = [];
    for (const id of connections) {
      if ((await ports.ssoConnections.settingsOf(id))?.domainVerified === true) active.push(id);
    }
    const signedInBy = await signInConnectionOf(ports, { session, organization });
    const found = await ports.sessions.byId(session);
    const reason = enforcementRefusalReason({
      state: stored?.state ?? 'off',
      hasActiveConnection: active.length > 0,
      isSignedInBySso:
        found?.person === person && signedInBy !== undefined && active.includes(signedInBy),
      hasOwnerPasskey: (await ownersWithPasskeys(ports, organization)) > 0,
    });
    if (reason !== undefined) return refuse(reason);
    const enforced: PuniRollout = { ...stored, organization, state: 'enforced' };
    await ports.rolloutSettings.save(enforced);
    const unbacked = await unbackedGrantsOf(ports, organization, connections);
    await ports.revokeGrants(unbacked);
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'enforcement.on',
      target: `organization:${organization}`,
      summary: `enforced SSO and revoked ${String(unbacked.length)} grants no SSO sign-in backed`,
      at: ports.clock.now(),
    });
    return { rollout: bodyOf(organization, enforced) };
  });
}

/**
 * Ends enforcement, back to SSO available, under organization:<id>: by an owner or admin in a
 * session signed in through one of the organization's connections, or in an owner's recovery.
 */
export function turnOffEnforcement(
  ports: PuniEnforcementPorts,
  actor: PuniEnforcementActor,
): Promise<{ readonly rollout: PuniRolloutBody } | PuniRefused> {
  const { organization, person, session } = actor;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    if (!(await isManager(ports, actor))) return refuse('not-permitted');
    const stored = await ports.rolloutSettings.byOrganization(organization);
    if (stored?.state !== 'enforced') return { rollout: bodyOf(organization, stored) };
    const refusal = await enforcedSettingsRefusal(ports, { session, organization });
    if (refusal !== undefined) return { refusal };
    const available: PuniRollout = { ...stored, state: 'available' };
    await ports.rolloutSettings.save(available);
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'enforcement.off',
      target: `organization:${organization}`,
      summary: 'ended the enforcement of SSO, which is available again',
      at: ports.clock.now(),
    });
    return { rollout: bodyOf(organization, available) };
  });
}

export interface PuniPasskeyDeletionPorts extends PuniAccountChangePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'ofOrganization' | 'ofPerson'>;
  readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'>;
  readonly waysIn: Pick<PuniWaysInRepository, 'ofPerson' | 'remove'>;
}

async function ownedOrganizationsOf(
  { memberships }: Pick<PuniPasskeyDeletionPorts, 'memberships'>,
  person: string,
): Promise<readonly string[]> {
  const owned = (await memberships.ofPerson(person)).filter(({ role }) => role === 'owner');
  return owned.map(({ organization }) => organization).sort();
}

/**
 * Deletes a passkey of the person's, in place of the plugin's route, which writes past the running
 * transaction. It takes organization:<id> of each organization the person owns, by id, before it
 * reads, as turning enforcement on does, and refuses where an enforcing one would be left with no
 * owner who has a passkey. One the person came to own meanwhile has it start again.
 */
export async function deletePasskey(
  ports: PuniPasskeyDeletionPorts,
  {
    person,
    session,
    passkey,
  }: { readonly person: string; readonly session: string; readonly passkey: string },
): Promise<{ readonly deleted: string } | PuniRefused> {
  const confined = await accountChangeRefusal(ports, session);
  if (confined !== undefined) return { refusal: confined };
  for (let attempt = 1; attempt <= deletionAttempts; attempt += 1) {
    const owned = await ownedOrganizationsOf(ports, person);
    const answer = await ports.transactionRunner.run(async () => {
      for (const organization of owned) await ports.locks.lock(`organization:${organization}`);
      const nowOwned = await ownedOrganizationsOf(ports, person);
      if (nowOwned.some((organization) => !owned.includes(organization))) return 'more-to-lock';
      if (!(await ports.waysIn.ofPerson(person)).passkeys.includes(passkey)) {
        return refuse('passkey-not-found');
      }
      for (const organization of nowOwned) {
        const state = await ports.rollouts.stateOf(organization);
        if (state !== 'enforced') continue;
        const left = await ownersWithPasskeys(ports, organization, { person, passkey });
        if (isOwnerPasskeyLost({ state, ownersWithPasskeysLeft: left })) {
          return refuse('last-owner-passkey');
        }
      }
      await ports.waysIn.remove('passkeys', [passkey]);
      return { deleted: passkey };
    });
    if (answer !== 'more-to-lock') return answer;
  }
  throw new PuniOwnedOrganizationsUnsettled({ details: { person, attempts: deletionAttempts } });
}
