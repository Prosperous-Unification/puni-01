import type { PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

export const adrAdd: PuniRecordAddCommandDefinition<'burokrat adr add'> = {
  request: 'burokrat adr add',
  kind: 'adr',
  sections: ['Decision', 'Why', 'Options rejected'],
  noun: 'decision',
  summarises: 'What was decided',
};
