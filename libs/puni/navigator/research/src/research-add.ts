import type { PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

export const researchAdd: PuniRecordAddCommandDefinition<'navigator research add'> = {
  request: 'navigator research add',
  kind: 'research',
  sections: [],
  noun: 'research',
  summarises: 'What the research found',
};
