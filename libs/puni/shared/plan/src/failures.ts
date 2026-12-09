import { defineException } from 'application-exception';

export const PuniLeafScheduleRefused = defineException({
  tag: 'puni/shared-plan/LeafScheduleRefused',
  message: ({ reason }: { readonly reason: string }) => `the leaves cannot be scheduled: ${reason}`,
});

export const PuniPointUnknown = defineException({
  tag: 'puni/shared-plan/PointUnknown',
  message: ({ point }: { readonly point: string }) => `the plan holds no point ${point}`,
});
