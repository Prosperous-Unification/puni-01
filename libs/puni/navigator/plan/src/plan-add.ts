import type { PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

export const planAdd: PuniRecordAddCommandDefinition<'navigator plan add'> = {
  request: 'navigator plan add',
  kind: 'plan',
  sections: [],
  noun: 'plan',
  summarises: 'What the plan decides',
};
