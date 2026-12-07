import { defineException } from 'application-exception';

export const PuniJsonFileUnreadable = defineException({
  tag: 'puni/workflow-run/JsonFileUnreadable',
  message: ({ reason }: { readonly reason: string }) => reason,
});
