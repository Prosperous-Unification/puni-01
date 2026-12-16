import type {
  PuniAgent,
  PuniGrant,
  PuniGrantId,
  PuniLastUse,
} from '@puni-monorepo/user-platform-domain';

export interface PuniGrantRepository {
  add(grant: PuniGrant): Promise<void>;
  byId(id: PuniGrantId): Promise<PuniGrant | undefined>;
  /** From the grant's parent to the root. */
  ancestorsOf(id: PuniGrantId): Promise<readonly PuniGrant[]>;
  activeOfPerson(person: string): Promise<readonly PuniGrant[]>;
  activeChildrenOf(parents: readonly PuniGrantId[]): Promise<readonly PuniGrant[]>;
  /** `stale`, and no write, unless the stored version is the one just before `grant.version`. */
  replace(grant: PuniGrant): Promise<'replaced' | 'stale'>;
}

/** What issuance and refresh write of a grant's use: its last use, its lapse and its end. */
export interface PuniGrantUseRepository {
  /** When it was made and last used; absent for a grant that is not stored. */
  useOf(id: PuniGrantId): Promise<{ readonly madeAt: Date; readonly lastUsedAt: Date } | undefined>;
  /**
   * One conditional write, which never moves last use back: `idle`, and none, for a grant revoked,
   * ended or idle at `at`. A use that a later one passed is `recorded` by that one. `idleUntil` and
   * `expiresAt`, where given, move with it.
   */
  recordUse(use: {
    readonly id: PuniGrantId;
    readonly at: Date;
    readonly idleUntil?: Date | undefined;
    readonly expiresAt?: Date | undefined;
  }): Promise<'recorded' | 'idle'>;
  /**
   * One conditional write that revokes it: `live`, and none, unless it is active and either idle at
   * `at` by its stored deadline or not used since `unusedSince`, by its organization's idle timeout.
   */
  lapse(due: {
    readonly id: PuniGrantId;
    readonly at: Date;
    readonly unusedSince: Date;
  }): Promise<'lapsed' | 'live'>;
}

/** Delegations past their end that no refresh has revoked yet, which a daily job ends. */
export interface PuniEndedDelegationRepository {
  activeDelegationsEndedBy(at: Date): Promise<readonly PuniGrant[]>;
}

/** The grants of an organization, which its membership changes revoke and its selection finds. */
export interface PuniOrganizationGrantRepository {
  activeOfOrganization(organization: string): Promise<readonly PuniGrant[]>;
  /** The one active self grant a session has in an organization, if it has one. */
  activeSelfGrantOf(key: {
    readonly session: string;
    readonly organization: string;
  }): Promise<PuniGrant | undefined>;
}

export interface PuniSelfGrantHistoryRepository {
  /** The latest use of any self grant the session has had in the organization, revoked ones too. */
  lastSelfGrantUseOf(key: {
    readonly session: string;
    readonly organization: string;
  }): Promise<PuniLastUse | undefined>;
}

export interface PuniSelfGrantEndRepository {
  /**
   * One conditional write that revokes an active self grant and moves both its deadlines to `at`,
   * so that no later policy lengthens it; nothing where it is not active.
   */
  endSelfGrant(end: { readonly id: PuniGrantId; readonly at: Date }): Promise<void>;
}

export interface PuniAgentRepository {
  add(agent: PuniAgent): Promise<void>;
  byId(id: string): Promise<PuniAgent | undefined>;
  ownedBy(owner: {
    readonly person: string;
    readonly organization: string;
  }): Promise<readonly PuniAgent[]>;
  /** The one agent that stands for the person when the client acts as them in the organization. */
  implicitOf(key: {
    readonly person: string;
    readonly client: string;
    readonly organization: string;
  }): Promise<PuniAgent | undefined>;
}
