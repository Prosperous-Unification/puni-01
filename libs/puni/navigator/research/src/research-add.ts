import type { RecordAddLeaf } from '@puni-monorepo/shared-records';

/** `research add`: a `research` record, its body by default only a heading of its title. */
export const researchAdd: RecordAddLeaf<'research add'> = {
  request: 'research add',
  kind: 'research',
  sections: [],
  noun: 'research',
  summarises: 'What the research found',
};
