import { isRecord, recordPlaceOf } from '@puni-monorepo/shared-checkout';
import { isPercent, needsOwner, recordedPointScoreProblem } from '@puni-monorepo/shared-points';
import { judgeForm2 } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanForm2,
  readRecordBody,
  readRecordData,
  readRecordPoints,
  recordDataSchemas,
  type PuniRecordFile,
  inPercent,
  isPlanForm2Schema,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

export const planChecksRulesVersion = 10;
export const scoredRecordPointsRulesVersion = 15;

function isForm2(document: unknown): document is PuniPlanForm2 {
  return isRecord(document) && isPlanForm2Schema(document['schema']);
}

function isSuperseded(path: string, { files, records }: PuniRuleReading): boolean {
  const frontMatter = records.readFrontMatter(files, path);
  return 'fields' in frontMatter && frontMatter.fields.some(({ key }) => key === 'superseded-by');
}

function planBreaches(
  { path, kind }: PuniRecordFile,
  reading: PuniRuleReading,
  mode: 'legacy' | 'scored-points',
): PuniRuleBreach[] {
  if (kind !== 'plan' || isSuperseded(path, reading)) return [];
  const body = readRecordBody(reading.files.readText(path));
  if (body === undefined) return [];
  const held = readRecordData(kind, body, recordDataSchemas);
  const requireScoredPoints = mode === 'scored-points';
  if (
    held.kind === 'none' &&
    requireScoredPoints &&
    recordPlaceOf(path)?.status !== '040-completed'
  ) {
    return [{ path, message: 'has no form-2 plan data' }];
  }
  if (held.kind !== 'document' || !isForm2(held.document)) return [];
  const document = held.document;
  const status = recordPlaceOf(path)?.status;
  if (document.outcome === 'draft' && status !== '010-draft') {
    const frontMatter = reading.records.readFrontMatter(reading.files, path);
    const dropped =
      status === '040-completed' &&
      'fields' in frontMatter &&
      frontMatter.fields.some(({ key, value }) => key === 'prev-status' && value === '010-draft');
    if (!dropped)
      return [
        {
          path,
          message:
            'holds a draft plan, which must stay in 010-draft until accepted or be dropped to 040-completed',
        },
      ];
  }
  const work =
    document.plan === undefined
      ? []
      : judgeForm2(
          { ...document, plan: document.plan },
          Infinity,
          requireScoredPoints ? 'current' : 'legacy',
        );
  const scoreMode = document.schema === 'puni.plan/6' ? 'legacy-fractions' : 'whole';
  const scores = requireScoredPoints
    ? inPercent(document).points.flatMap((point) => {
        if (scoreMode === 'legacy-fractions' && !needsOwner(point)) return [];
        const explicit = scoreMode === 'whole' ? point.other : undefined;
        if (explicit !== undefined && !isPercent(explicit))
          return [{ path, message: 'the other weight of ' + point.id + ' is not a percentage' }];
        const remaining = 100 - (point.forecast ?? []).reduce((sum, { chance }) => sum + chance, 0);
        const other =
          explicit ?? (scoreMode === 'legacy-fractions' ? Math.max(0, remaining) : remaining);
        const message = recordedPointScoreProblem({ ...point, other }, scoreMode);
        return message === undefined ? [] : [{ path, message }];
      })
    : [];
  return [...work.map(({ reason }) => ({ path, message: reason })), ...scores];
}

const planRemedy =
  'fix the plan data before the record is published; once it is filed, supersede it with a plan that passes, or remove it';

export const judgeFiledPlans: PuniRepositoryRule = {
  id: 'records.plan',
  since: planChecksRulesVersion,
  until: scoredRecordPointsRulesVersion,
  remedy: planRemedy,
  judge: (reading) =>
    reading.records.list(reading.files).flatMap((file) => planBreaches(file, reading, 'legacy')),
};

export const judgeScoredFiledPlans: PuniRepositoryRule = {
  id: judgeFiledPlans.id,
  since: scoredRecordPointsRulesVersion,
  remedy: planRemedy,
  judge: (reading) =>
    reading.records
      .list(reading.files)
      .flatMap((file) => planBreaches(file, reading, 'scored-points')),
};

export const judgeRecordPoints: PuniRepositoryRule = {
  id: 'records.points',
  since: scoredRecordPointsRulesVersion,
  remedy:
    'file scored owner points in a json puni-points block, with an empty points list when there are none',
  judge: (reading) =>
    reading.records.list(reading.files).flatMap(({ kind, path }): PuniRuleBreach[] => {
      const body = readRecordBody(reading.files.readText(path));
      if (body === undefined) return [];
      const held = readRecordPoints(body);
      if (held.kind === 'invalid') return held.problems.map((message) => ({ path, message }));
      return held.kind === 'none' &&
        kind === 'research' &&
        recordPlaceOf(path)?.status === '010-draft' &&
        !isSuperseded(path, reading)
        ? [{ path, message: 'has no scored points block (json puni-points)' }]
        : [];
    }),
};
