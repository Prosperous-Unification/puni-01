import {
  createRecordAddCommand,
  type RecordAddLeaf,
  recordAddParser,
} from '@puni-monorepo/shared-records';

/** `plan add`: a `plan` record, its body by default only a heading of its title. */
const planAdd: RecordAddLeaf<'plan add'> = {
  request: 'plan add',
  kind: 'plan',
  sections: [],
  noun: 'plan',
  summarises: 'What the plan decides',
};

/** One plan to file, with the options of `recordAddParser`. */
export const planAddParser = recordAddParser(planAdd);

/**
 * The `plan add` command: files the plan in `nav/plans/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export const createPlanAddCommand = createRecordAddCommand(planAdd);
