import { defineException } from 'application-exception';

/** What a plan is to start from does not fit: its intent is not in force, or the plans it replaces differ. */
export const PlanStartInvalid = defineException({
  tag: 'puni/shared-plan/PlanStartInvalid',
  message: ({ reason }: { readonly reason: string }) => `the plan cannot start: ${reason}`,
});

/** Leaves of a plan that cannot be scheduled: a dependency on no item, a cycle, or a limit below one. */
export const LeafScheduleRefused = defineException({
  tag: 'puni/shared-plan/LeafScheduleRefused',
  message: ({ reason }: { readonly reason: string }) => `the leaves cannot be scheduled: ${reason}`,
});
