import type { PuniRecordAddCommandDefinition } from '@puni-monorepo/shared-records';

/** `adr add`: an `adr` record, its body by default a heading of its title and the empty sections every decision fills. */
export const adrAdd: PuniRecordAddCommandDefinition<'burokrat adr add'> = {
  request: 'burokrat adr add',
  kind: 'adr',
  sections: ['Decision', 'Why', 'Options rejected'],
  noun: 'decision',
  summarises: 'What was decided',
};
