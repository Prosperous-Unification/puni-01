import { defineException } from 'application-exception';

/** An inspection says a question was answered or assumed, and the answer or the option is not there. */
export const PuniBasisIncomplete = defineException({
  tag: 'puni/shared-intent/BasisIncomplete',
  message: ({ question, missing }: { readonly question: string; readonly missing: string }) =>
    `the question ${question} of the inspection cannot be copied: it has no ${missing}`,
});
