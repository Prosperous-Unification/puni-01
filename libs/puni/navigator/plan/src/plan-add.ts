import type { PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

/** `plan add`: a `plan` record, its body by default only a heading of its title. */
export const planAdd: PuniRecordAddCommandDefinition<'navigator plan add'> = {
  request: 'navigator plan add',
  kind: 'plan',
  sections: [],
  noun: 'plan',
  summarises: 'What the plan decides',
};
