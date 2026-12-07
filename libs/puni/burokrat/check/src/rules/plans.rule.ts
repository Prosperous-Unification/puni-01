import { judgeForm2 } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniRecordFile,
  isPlanForm2Schema,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

/** The rules epoch from which every filed plan of form 2 that holds a plan must pass the form-2 checks. */
export const planChecksEpoch = 10;

/** The document a record's data block holds, or nothing when it holds none or an invalid one. */
function documentOf({ path, kind }: PuniRecordFile, { files }: PuniRuleReading): unknown {
  const body = readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = readRecordData(kind, body, recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
}

/** A plan of form 2 that holds a plan, whatever its outcome. */
type HeldPlan = Extract<PuniPlanForm2, { readonly plan: unknown }> & {
  readonly plan: NonNullable<PuniPlanForm2['plan']>;
};

/** Whether `document` is a plan of form 2 that holds a plan. */
const holdsPlan = (document: unknown): document is HeldPlan =>
  typeof document === 'object' &&
  document !== null &&
  isPlanForm2Schema(Reflect.get(document, 'schema')) &&
  Reflect.get(document, 'plan') !== undefined;

/** Whether the record at `path` names its successor in `superseded-by`. */
function isSuperseded(path: string, { files, records }: PuniRuleReading): boolean {
  const frontMatter = records.readFrontMatter(files, path);
  return 'fields' in frontMatter && frontMatter.fields.some(({ key }) => key === 'superseded-by');
}

/**
 * Every plan record whose data is a plan of form 2 holding a plan passes `judgeForm2`, with no
 * limit on a leaf's size, which is the run's: each problem is a breach of its own. It holds
 * whatever the plan's outcome and whichever status directory the record is in, for a status move
 * changes no data; a superseded plan is not judged, for its successor is. Data that does not read
 * is the `records.data` rule's.
 */
export const judgeFiledPlans: PuniRepositoryRule = {
  id: 'records.plan',
  since: planChecksEpoch,
  remedy:
    'fix the plan data before the record is published; once it is filed, supersede it with a plan that passes, or remove it',
  judge: (reading) =>
    reading.records.list(reading.files).flatMap((file): PuniRuleBreach[] => {
      if (file.kind !== 'plan' || isSuperseded(file.path, reading)) return [];
      const document = documentOf(file, reading);
      if (!holdsPlan(document)) return [];
      return judgeForm2(document, Infinity).map(({ reason }) => ({
        path: file.path,
        message: reason,
      }));
    }),
};
