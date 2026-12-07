import { defineException } from 'application-exception';

/** A JSON file a call reads, such as a reply, that cannot be read or does not hold JSON. */
export const PuniJsonFileUnreadable = defineException({
  tag: 'puni/workflow-run/JsonFileUnreadable',
  message: ({ reason }: { readonly reason: string }) => reason,
});
