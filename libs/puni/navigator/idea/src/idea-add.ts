import { ideaSections, type PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

export const ideaAdd: PuniRecordAddCommandDefinition<'navigator idea add'> = {
  request: 'navigator idea add',
  kind: 'idea',
  sections: ideaSections,
  noun: 'idea',
  summarises: 'What the idea is',
};
