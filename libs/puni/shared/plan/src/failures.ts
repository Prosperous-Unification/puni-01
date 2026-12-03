import { defineException } from 'application-exception';

/** What a plan is to start from does not fit: its intent is not in force, or the plans it replaces differ. */
export const PlanStartInvalid = defineException({
  tag: 'puni/shared-plan/PlanStartInvalid',
  message: ({ reason }: { readonly reason: string }) => `the plan cannot start: ${reason}`,
});
