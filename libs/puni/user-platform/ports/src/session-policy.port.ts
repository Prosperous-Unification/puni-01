import type { PuniSessionPolicy } from '@puni-monorepo/user-platform-domain';

export interface PuniSessionPolicyRepository {
  /** Absent for an organization that has set none, which the platform's defaults then bound. */
  ofOrganization(organization: string): Promise<PuniSessionPolicy | undefined>;
}
