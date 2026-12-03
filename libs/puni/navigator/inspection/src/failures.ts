import { defineException } from 'application-exception';

/** The answers file of a run cannot be read or written, or holds a line that is no answer. */
export const AnswersFileUnusable = defineException({
  tag: 'puni/navigator-inspection/AnswersFileUnusable',
  message: ({ path, reason }: { readonly path: string; readonly reason: string }) =>
    `the answers file ${path} cannot be used: ${reason}`,
});
