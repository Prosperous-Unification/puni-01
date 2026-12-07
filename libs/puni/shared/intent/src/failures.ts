import { defineException } from 'application-exception';

export const PuniBasisIncomplete = defineException({
  tag: 'puni/shared-intent/BasisIncomplete',
  message: ({ question, missing }: { readonly question: string; readonly missing: string }) =>
    `the question ${question} of the inspection cannot be copied: it has no ${missing}`,
});
