import { isRecord, type PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import { percentOfTenths, roundedPercent } from '@puni-monorepo/shared-points';
import {
  judgePlanForm2,
  type PuniPlanForm2,
  type PuniRecordDataSchemas,
  type PuniRecordsCatalog,
  readDataSchemaNames,
  readRecordBody,
  readRecordData,
  recordTextWithData,
} from '@puni-monorepo/shared-records';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniRecordMigrateInput } from './contract';

type Rewritten = { readonly document: object } | { readonly problem: string };

type Point = PuniPlanForm2['points'][number];

type Forecast = NonNullable<Point['forecast']>;

const forecastInPercent = (forecast: Forecast): Forecast =>
  forecast.map((said) => ({ ...said, chance: roundedPercent(said.chance) }));

/** A whole percent is all `puni.plan/8` holds, so each share is rounded as the plan's confidence is. */
function pointInPercent(point: Point): Point {
  const { impact, forecast, confidence, history } = point;
  return {
    ...point,
    ...(impact === undefined ? {} : { impact: percentOfTenths(impact) }),
    ...(forecast === undefined ? {} : { forecast: forecastInPercent(forecast) }),
    ...(confidence === undefined ? {} : { confidence: roundedPercent(confidence) }),
    ...(history === undefined
      ? {}
      : {
          history: history.map((held) => ({
            ...held,
            impact: percentOfTenths(held.impact),
            forecast: forecastInPercent(held.forecast),
          })),
        }),
  };
}

function workInPercent(
  plan: NonNullable<PuniPlanForm2['plan']>,
): NonNullable<PuniPlanForm2['plan']> {
  return {
    ...plan,
    workItems: plan.workItems.map((leaf) => ({
      ...leaf,
      estimates: leaf.estimates.map((estimate) =>
        estimate.confidence === undefined
          ? estimate
          : { ...estimate, confidence: roundedPercent(estimate.confidence) },
      ),
    })),
  };
}

function planFromVersion6(value: object): Rewritten {
  const read = judgePlanForm2(value);
  if ('problem' in read) return read;
  const filed = read.document;
  const converted = {
    ...filed,
    schema: 'puni.plan/8',
    points: filed.points.map(pointInPercent),
    confidence: roundedPercent(filed.confidence),
  } as const;
  if (filed.plan === undefined) return { document: converted };
  const before = acceptedForm2Digest({ ...filed, plan: filed.plan });
  const acceptance = 'acceptance' in filed ? filed.acceptance : undefined;
  if (acceptance?.kind === 'owner' && acceptance.digest !== before) {
    return { problem: `its owner accepted ${acceptance.digest}, and it holds ${before}` };
  }
  const plan = workInPercent(filed.plan);
  const after = acceptedForm2Digest({ ...converted, plan });
  return {
    document: {
      ...converted,
      plan,
      reviews: filed.reviews.map((review) =>
        review.digest === before ? { ...review, digest: after } : review,
      ),
      ...(acceptance?.kind === 'owner' ? { acceptance: { ...acceptance, digest: after } } : {}),
    },
  };
}

const rewrites: Readonly<Partial<Record<string, (document: object) => Rewritten>>> = {
  'puni.plan/6 to puni.plan/8': planFromVersion6,
  'puni.plan/7 to puni.plan/8': (document) => ({
    document: { ...document, schema: 'puni.plan/8' },
  }),
};

function migratedText(
  text: string,
  { kind, from, to }: PuniRecordMigrateInput,
  schemas: PuniRecordDataSchemas,
): { readonly text: string } | { readonly problems: readonly string[] } | undefined {
  const body = readRecordBody(text);
  if (body === undefined) return { problems: ['has front matter that cannot be read'] };
  const names = readDataSchemaNames(body);
  if ('problems' in names) return names;
  if (!names.names.includes(from)) return undefined;
  const held = readRecordData(kind, body, schemas);
  if (held.kind === 'invalid') return held;
  if (held.kind === 'none' || !isRecord(held.document)) {
    return { problems: [`holds no ${from} document`] };
  }
  const rewrite = rewrites[`${from} to ${to}`];
  const rewritten = rewrite?.(held.document) ?? { problem: `has no rewrite to ${to}` };
  if ('problem' in rewritten) return { problems: [rewritten.problem] };
  const migrated = recordTextWithData(text, rewritten.document);
  const reread = readRecordData(kind, readRecordBody(migrated) ?? '', schemas);
  return reread.kind === 'invalid'
    ? { problems: reread.problems.map((problem) => `as ${to} ${problem}`) }
    : { text: migrated };
}

export function migrateRecords(
  recordsCatalog: PuniRecordsCatalog,
  files: PuniCheckoutFiles,
  schemas: PuniRecordDataSchemas,
  migration: PuniRecordMigrateInput,
): readonly string[] {
  const { kind, from, to } = migration;
  if (rewrites[`${from} to ${to}`] === undefined || !from.startsWith(`puni.${kind}/`)) {
    return refuseCall(
      `no migration rewrites ${kind} records from ${from} to ${to}; there are: ${Object.keys(rewrites).join(', ')}`,
    );
  }
  const written: { readonly path: string; readonly text: string }[] = [];
  const problems: string[] = [];
  for (const { path, kind: held } of recordsCatalog.list(files)) {
    if (held !== kind) continue;
    const migrated = migratedText(files.readText(path), migration, schemas);
    if (migrated === undefined) continue;
    if ('problems' in migrated) problems.push(...migrated.problems.map((it) => `${path} ${it}`));
    else written.push({ path, text: migrated.text });
  }
  if (problems.length > 0) {
    return defectCall(
      `${problems.join('; ')}; nothing was written; fix: correct each record named, in the records repository, then rerun`,
    );
  }
  for (const { path, text } of written) files.write(path, text);
  return written.map(({ path }) => path);
}
