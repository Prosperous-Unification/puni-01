import type { PuniAgent, PuniGrant, PuniGrantId } from '@puni-monorepo/user-platform-domain';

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

/** The grants of an organization, which its membership changes revoke and its selection finds. */
export interface PuniOrganizationGrantRepository {
  activeOfOrganization(organization: string): Promise<readonly PuniGrant[]>;
  /** The one active self grant a session has in an organization, if it has one. */
  activeSelfGrantOf(key: {
    readonly session: string;
    readonly organization: string;
  }): Promise<PuniGrant | undefined>;
}

export interface PuniAgentRepository {
  add(agent: PuniAgent): Promise<void>;
  byId(id: string): Promise<PuniAgent | undefined>;
  ownedBy(owner: {
    readonly person: string;
    readonly organization: string;
  }): Promise<readonly PuniAgent[]>;
}
