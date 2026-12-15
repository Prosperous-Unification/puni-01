import type {
  PuniActivity,
  PuniClock,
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
