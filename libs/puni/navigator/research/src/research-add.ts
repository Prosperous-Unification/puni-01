import type { RecordAddLeaf } from '@puni-monorepo/shared-records';

/** `research add`: a `research` record, its body by default only a heading of its title. */
export const researchAdd: RecordAddLeaf<'navigator research add'> = {
  request: 'navigator research add',
  kind: 'research',
  sections: [],
  noun: 'research',
  summarises: 'What the research found',
};
