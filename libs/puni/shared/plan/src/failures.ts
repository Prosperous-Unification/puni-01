import { defineException } from 'application-exception';

export const PuniLeafScheduleRefused = defineException({
  tag: 'puni/shared-plan/LeafScheduleRefused',
  message: ({ reason }: { readonly reason: string }) => `the leaves cannot be scheduled: ${reason}`,
});
