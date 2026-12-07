import type { PuniRecordAddLeaf } from '@puni-monorepo/shared-records';

/** `research add`: a `research` record, its body by default only a heading of its title. */
export const researchAdd: PuniRecordAddLeaf<'navigator research add'> = {
  request: 'navigator research add',
  kind: 'research',
  sections: [],
  noun: 'research',
  summarises: 'What the research found',
};
