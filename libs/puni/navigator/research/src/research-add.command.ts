import {
  createRecordAddCommand,
  type RecordAddLeaf,
  recordAddParser,
} from '@puni-monorepo/shared-records';

/** `research add`: a `research` record, its body by default only a heading of its title. */
const researchAdd: RecordAddLeaf<'research add'> = {
  request: 'research add',
  kind: 'research',
  sections: [],
  noun: 'research',
  summarises: 'What the research found',
};

/** One research to file, with the options of `recordAddParser`. */
export const researchAddParser = recordAddParser(researchAdd);

/**
 * The `research add` command: files the record in `nav/research/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export const createResearchAddCommand = createRecordAddCommand(researchAdd);
