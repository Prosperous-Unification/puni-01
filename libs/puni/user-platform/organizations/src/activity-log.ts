import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { mayReadActivityLog } from '@puni-monorepo/user-platform-domain';
import type {
  PuniActivity,
  PuniActivityFilter,
  PuniClock,
  PuniMembershipRepository,
  PuniOrganizationRepository,
} from '@puni-monorepo/user-platform-ports';

export interface PuniActivityLogPorts {
  readonly clock: PuniClock;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
}

/** Writes the row in the running transaction, so that it commits or rolls back with its change. */
export function recordActivity(
  { clock, organizations }: PuniActivityLogPorts,
  activity: Omit<PuniActivity, 'at'>,
): Promise<void> {
  return organizations.addActivity({ ...activity, at: clock.now() });
}

export interface PuniActivityReadingPorts {
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'activityMatching'>;
}

/** The most rows one reading shows; an earlier `to` shows the older ones. */
export const activityPageRows = 200;

type PuniActivityQuery = Omit<PuniActivityFilter, 'organization' | 'limit'>;

/** The newest rows first, to an owner or admin of the organization; nobody else reads them. */
export async function activityShownTo(
  ports: PuniActivityReadingPorts,
  {
    organization,
    person,
    query,
  }: { readonly organization: string; readonly person: string; readonly query: PuniActivityQuery },
): Promise<
  { readonly activity: readonly PuniActivity[] } | { readonly refusal: PuniNamedErrorBody }
> {
  const role = (await ports.memberships.byKey({ organization, person }))?.role;
  if (!mayReadActivityLog(role)) {
    const reason = 'only an owner or admin of the organization reads its activity log';
    return { refusal: { error: 'not-permitted', error_description: reason } };
  }
  const filter = { ...query, organization, limit: activityPageRows };
  return { activity: await ports.organizations.activityMatching(filter) };
}
