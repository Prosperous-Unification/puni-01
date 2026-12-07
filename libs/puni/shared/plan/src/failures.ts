import { defineException } from 'application-exception';

/** Leaves of a plan that cannot be scheduled: a dependency on no item, a cycle, or a limit below one. */
export const PuniLeafScheduleRefused = defineException({
  tag: 'puni/shared-plan/LeafScheduleRefused',
  message: ({ reason }: { readonly reason: string }) => `the leaves cannot be scheduled: ${reason}`,
});
