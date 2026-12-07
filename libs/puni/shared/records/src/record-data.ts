import { isRecord, type PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { type as arktype } from 'arktype';
import { buildReportV1Schema, buildReportV2Schema, buildReportV3Schema } from './build-report';
import { inspectionDocumentSchema } from './inspection-document';
import { intentDocumentSchema } from './intent-document';
import { planDocumentSchema } from './plan-document';
import {
  planForm2DataV2Schema,
  planForm2DataV3Schema,
  planForm2DataV4Schema,
  planForm2DataV5Schema,
  planForm2DataV6Schema,
} from './plan-form-2';

/** The data schemas of one record kind. */
export interface PuniRecordKindDataSchemas {
  /** Whether a record of the kind must hold a data block, or may. */
  readonly presence: 'required' | 'optional';
  /** The schema of each version ever filed, by its number from 1. */
  readonly versions: Readonly<Record<number, arktype.Any<unknown>>>;
}

/** The data schemas of each record kind that has any. */
export type PuniRecordDataSchemas = Readonly<
  Partial<Record<PuniRecordKind, PuniRecordKindDataSchemas>>
>;

/**
 * The data schemas of the records this `puni` knows. A plan may go without a block: those filed
 * before plans had one hold none. An assessment holds one only when it is a build report.
 */
export const recordDataSchemas: PuniRecordDataSchemas = {
  assessment: {
    presence: 'optional',
    versions: { 1: buildReportV1Schema, 2: buildReportV2Schema, 3: buildReportV3Schema },
  },
  inspection: { presence: 'required', versions: { 1: inspectionDocumentSchema } },
  intent: { presence: 'required', versions: { 1: intentDocumentSchema } },
  plan: {
    presence: 'optional',
    versions: {
      1: planDocumentSchema,
      2: planForm2DataV2Schema,
      3: planForm2DataV3Schema,
      4: planForm2DataV4Schema,
      5: planForm2DataV5Schema,
      6: planForm2DataV6Schema,
    },
  },
};

/**
 * What a record's data block holds: its valid `document`; `none`, where its kind has no schema or may
 * go without a block; or every problem with it.
 */
export type PuniRecordDataReading =
  | { readonly kind: 'document'; readonly document: unknown }
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid'; readonly problems: readonly string[] };

/** The name a data block of `kind` at `version` gives in its `schema` field. */
function nameSchema(kind: PuniRecordKind, version: string): string {
  return `puni.${kind}/${version}`;
}

/** The text of one data block, and whether its fence closes. */
interface DataBlock {
  readonly text: string;
  readonly closed: boolean;
}

/**
 * The fenced blocks of the Markdown `body` opened as `json puni-data`, and the lines that open one
 * otherwise: with more or other words beside `puni-data`, or indented too far to be a fence. A fence
 * is indented at most three spaces, and one shown inside a longer fence is that fence's text.
 */
function findDataBlocks(body: string): { blocks: DataBlock[]; misopened: string[] } {
  const blocks: DataBlock[] = [];
  const misopened: string[] = [];
  let open: { marker: string; isData: boolean; lines: string[] } | undefined;
  for (const line of body.split(/\r?\n/u)) {
    const [, marker = '', info = ''] = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/u.exec(line) ?? [];
    if (open === undefined) {
      const isData = /^\s*json\s+puni-data\s*$/u.test(info);
      const isOpener = /^\s*(?:`{3,}(?!.*`)|~{3,}).*puni-data/iu.test(line);
      if (isOpener && !isData) misopened.push(line.trim());
      if (marker !== '') open = { marker, isData, lines: [] };
    } else if (marker.startsWith(open.marker) && info.trim() === '') {
      if (open.isData) blocks.push({ text: open.lines.join('\n'), closed: true });
      open = undefined;
    } else {
      open.lines.push(line);
    }
  }
  if (open?.isData === true) blocks.push({ text: open.lines.join('\n'), closed: false });
  return { blocks, misopened };
}

/** The document of `block`, valid against the one of `schemas` it names, or what is wrong with it. */
function readBlock(
  block: DataBlock,
  schemas: ReadonlyMap<unknown, arktype.Any<unknown>>,
): { readonly document: unknown } | { readonly problem: string } {
  if (!block.closed) return { problem: 'has a puni-data block whose fence never closes' };
  let value: unknown;
  try {
    value = JSON.parse(block.text);
  } catch (cause) {
    return { problem: `has a puni-data block that is not JSON: ${describeCause(cause)}` };
  }
  const schema = isRecord(value) ? schemas.get(value['schema']) : undefined;
  if (schema === undefined) {
    const names = [...schemas.keys()].join(', ');
    return { problem: `has a puni-data block whose schema is not one of ${names}` };
  }
  const document = schema(value);
  return document instanceof arktype.errors
    ? { problem: `has an invalid puni-data block: ${document.summary}` }
    : { document };
}

/**
 * Reads the data block of a record of `kind` whose text after its front matter is `body`, by
 * `schemas`: where its kind has a schema, at most one block, valid against the version its
 * `schema` field names as `puni.<kind>/<version>`, and exactly one where the kind requires it. A block
 * opened in any other form is invalid, not absent.
 */
export function readRecordData(
  kind: PuniRecordKind,
  body: string,
  schemas: PuniRecordDataSchemas,
): PuniRecordDataReading {
  const known = schemas[kind];
  if (known === undefined) return { kind: 'none' };
  const { blocks, misopened } = findDataBlocks(body);
  if (blocks.length === 0 && misopened.length === 0 && known.presence === 'optional')
    return { kind: 'none' };
  const byName = new Map(
    Object.entries(known.versions).map(([version, schema]) => [nameSchema(kind, version), schema]),
  );
  const readings = blocks.map((block) => readBlock(block, byName));
  const problems = readings.flatMap((reading) => ('problem' in reading ? [reading.problem] : []));
  if (blocks.length !== 1 && (blocks.length > 1 || misopened.length === 0)) {
    problems.unshift(`has ${String(blocks.length)} puni-data blocks; expected exactly one`);
  }
  problems.push(
    ...misopened.map(
      (line) =>
        `has a puni-data block opened by ${JSON.stringify(line)}; expected a fence of \`json puni-data\` alone, indented at most three spaces`,
    ),
  );
  const [only] = readings;
  return problems.length === 0 && only !== undefined && 'document' in only
    ? { kind: 'document', document: only.document }
    : { kind: 'invalid', problems };
}
