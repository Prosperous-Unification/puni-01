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

export const planChecksRulesVersion = 10;

function documentOf({ path, kind }: PuniRecordFile, { files }: PuniRuleReading): unknown {
  const body = readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = readRecordData(kind, body, recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
}

type HeldPlan = Extract<PuniPlanForm2, { readonly plan: unknown }> & {
  readonly plan: NonNullable<PuniPlanForm2['plan']>;
};

const holdsPlan = (document: unknown): document is HeldPlan =>
  typeof document === 'object' &&
  document !== null &&
  isPlanForm2Schema(Reflect.get(document, 'schema')) &&
  Reflect.get(document, 'plan') !== undefined;

function isSuperseded(path: string, { files, records }: PuniRuleReading): boolean {
  const frontMatter = records.readFrontMatter(files, path);
  return 'fields' in frontMatter && frontMatter.fields.some(({ key }) => key === 'superseded-by');
}

/** Whatever the status directory, for a status move changes no data; a superseded plan is left to its successor. */
export const judgeFiledPlans: PuniRepositoryRule = {
  id: 'records.plan',
  since: planChecksRulesVersion,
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
