import type { PuniSessionPolicy } from '@puni-monorepo/user-platform-domain';

export interface PuniSessionPolicyRepository {
  /** Absent for an organization that has set none, which the platform's defaults then bound. */
  ofOrganization(organization: string): Promise<PuniSessionPolicy | undefined>;
}

export interface PuniSessionPolicyChangeRepository {
  /** Its caller holds organization:<id>, under which a read finds the row this then replaces. */
  set(policy: PuniSessionPolicy & { readonly organization: string }): Promise<void>;
}
