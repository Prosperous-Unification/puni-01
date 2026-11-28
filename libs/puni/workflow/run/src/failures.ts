import { defineException } from 'application-exception';

/** A reply file that cannot be read, or that does not hold JSON. */
export const ReplyFileUnreadable = defineException({
  tag: 'puni/workflow-run/ReplyFileUnreadable',
  message: ({ reason }: { readonly reason: string }) => reason,
});
