import { isRecord, type PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { type as arktype } from 'arktype';
import { buildReportSchema, buildReportV3Schema } from './build-report';
import { convergenceReceiptSchema } from './convergence-receipt';
import { ideaDataSchema, ideaDataV1Schema } from './idea-data';
import { PuniRecordDataBlockUnsettled } from './failures';
import { planForm2DataSchema, planForm2V6DataSchema, planForm2V8DataSchema } from './plan-form-2';

/** The data schemas of one record kind. */
interface PuniRecordKindDataSchemas {
  /** Whether a record of the kind must hold a data block, or may. */
  readonly presence: 'required' | 'optional';
  /** The schema of each version, by its number: the highest, and each one a filed record holds. */
  readonly versions: Readonly<Record<number, arktype.Any<unknown>>>;
}

/** The data schemas of each record kind that has any. */
export type PuniRecordDataSchemas = Readonly<
  Partial<Record<PuniRecordKind, PuniRecordKindDataSchemas>>
>;

/**
 * Data schemas of known records. Plan rules judge if a status allows no block; build reports and
 * convergence receipts hold assessment data; ideas, from `records.idea-due`'s rules version.
 */
export const recordDataSchemas: PuniRecordDataSchemas = {
  assessment: {
    presence: 'optional',
    versions: { 3: buildReportV3Schema, 4: buildReportSchema, 5: convergenceReceiptSchema },
  },
  plan: {
    presence: 'optional',
    versions: { 6: planForm2V6DataSchema, 7: planForm2DataSchema, 8: planForm2V8DataSchema },
  },
  idea: { presence: 'optional', versions: { 1: ideaDataV1Schema, 2: ideaDataSchema } },
};

/** A change to a version no filed record holds is made in place, so no kind keeps another such version. */
export function unfiledVersionProblems(
  schemas: PuniRecordDataSchemas,
  filed: Readonly<Partial<Record<string, readonly string[]>>>,
): readonly string[] {
  return Object.entries(schemas).flatMap(([kind, { versions }]) => {
    const numbers = Object.keys(versions).map(Number);
    const highest = Math.max(...numbers);
    return numbers
      .filter((version) => version !== highest)
      .map((version) => nameSchema(kind, String(version)))
      .filter((name) => !(filed[kind] ?? []).includes(name))
      .map(
        (name) =>
          `${name} is held by no filed record and is not the highest version of ${kind}; fix: run bun run records:versions if a record holds it now, or else make its change in the highest version`,
      );
  });
}

/** A fenced block's document (its decoder's type), absence where it may be omitted, or problems. */
export type PuniRecordDataReading<Document = unknown> =
  | { readonly kind: 'document'; readonly document: Document }
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid'; readonly problems: readonly string[] };

/** The name a data block of `kind` at `version` gives in its `schema` field. */
function nameSchema(kind: string, version: string): string {
  return `puni.${kind}/${version}`;
}

/** The text of one data block, and whether its fence closes. */
interface DataBlock {
  readonly text: string;
  readonly closed: boolean;
  readonly start: number;
  readonly end: number;
}

/** `json puni-data` fences of `body` and misopened ones (other words, indent > 3); inner: text. */
type RecordFence = 'puni-data' | 'puni-points';

function findDataBlocks(
  body: string,
  name: RecordFence,
): { blocks: DataBlock[]; misopened: string[] } {
  const blocks: DataBlock[] = [];
  const misopened: string[] = [];
  let open: { marker: string; isData: boolean; lines: string[]; start: number } | undefined;
  const lines = body.split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    const [, marker = '', info = ''] = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/u.exec(line) ?? [];
    if (open === undefined) {
      const isData = info.trim().split(/\s+/u).join(' ') === 'json ' + name;
      const isOpener =
        /^(?:`{3,}(?!.*`)|~{3,})/u.test(line.trimStart()) && line.toLowerCase().includes(name);
      if (isOpener && !isData) misopened.push(line.trim());
      if (marker !== '') open = { marker, isData, lines: [], start: index };
    } else if (marker.startsWith(open.marker) && info.trim() === '') {
      if (open.isData) {
        blocks.push({ text: open.lines.join('\n'), closed: true, start: open.start, end: index });
      }
      open = undefined;
    } else {
      open.lines.push(line);
    }
  }
  if (open?.isData === true) {
    blocks.push({
      text: open.lines.join('\n'),
      closed: false,
      start: open.start,
      end: lines.length,
    });
  }
  return { blocks, misopened };
}

type BlockReading<Document> = { readonly document: Document } | { readonly problem: string };

function readBlock<Document>(
  block: DataBlock,
  name: RecordFence,
  decode: (value: unknown) => BlockReading<Document>,
): BlockReading<Document> {
  if (!block.closed) return { problem: `has a ${name} block whose fence never closes` };
  let value: unknown;
  try {
    value = JSON.parse(block.text);
  } catch (cause) {
    return { problem: `has a ${name} block that is not JSON: ${describeCause(cause)}` };
  }
  return decode(value);
}

export function readRecordFence<Document>(
  body: string,
  name: RecordFence,
  presence: 'optional' | 'required',
  decode: (value: unknown) => BlockReading<Document>,
): PuniRecordDataReading<Document> {
  const { blocks, misopened } = findDataBlocks(body, name);
  if (blocks.length === 0 && misopened.length === 0 && presence === 'optional')
    return { kind: 'none' };
  const readings = blocks.map((block) => readBlock(block, name, decode));
  const problems = readings.flatMap((reading) => ('problem' in reading ? [reading.problem] : []));
  if (blocks.length !== 1 && (blocks.length > 1 || misopened.length === 0)) {
    problems.unshift(`has ${String(blocks.length)} ${name} blocks; expected exactly one`);
  }
  problems.push(
    ...misopened.map(
      (line) =>
        `has a ${name} block opened by ${JSON.stringify(line)}; expected a fence of \`json ${name}\` alone, indented at most three spaces`,
    ),
  );
  const [only] = readings;
  return problems.length === 0 && only !== undefined && 'document' in only
    ? { kind: 'document', document: only.document }
    : { kind: 'invalid', problems };
}

/** The Markdown before a single trailing fence of this kind, if there is one. */
export function beforeTrailingRecordFence(body: string, name: RecordFence): string {
  const { blocks, misopened } = findDataBlocks(body, name);
  const [block] = blocks;
  if (block?.closed !== true || blocks.length !== 1 || misopened.length > 0) return body;
  const lines = body.split(/\r?\n/u);
  return lines.slice(block.end + 1).some((line) => line.trim() !== '')
    ? body
    : lines.slice(0, block.start).join('\n');
}

/** Whatever version each block names, and whether or not the block is valid against it. */
export function readDataSchemaNames(
  body: string,
): { readonly names: readonly string[] } | { readonly problems: readonly string[] } {
  const names: string[] = [];
  const problems: string[] = [];
  for (const block of findDataBlocks(body, 'puni-data').blocks) {
    if (!block.closed) {
      problems.push('has a puni-data block whose fence never closes');
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(block.text);
    } catch (cause) {
      problems.push(`has a puni-data block that is not JSON: ${describeCause(cause)}`);
      continue;
    }
    const schema = isRecord(value) ? value['schema'] : undefined;
    if (typeof schema === 'string') names.push(schema);
    else problems.push('has a puni-data block that names no schema');
  }
  return problems.length === 0 ? { names } : { problems };
}

/** `text` with its one closed data block holding `document` as filing writes it; other text as it was. */
export function recordTextWithData(text: string, document: unknown): string {
  const { blocks } = findDataBlocks(text, 'puni-data');
  const [block] = blocks;
  if (block?.closed !== true || blocks.length !== 1) {
    throw new PuniRecordDataBlockUnsettled({ details: { blocks: blocks.length } });
  }
  const lines = text.split('\n');
  const json = JSON.stringify(document, null, 2);
  return [...lines.slice(0, block.start + 1), json, ...lines.slice(block.end)].join('\n');
}

/**
 * Reads a `kind` record's data block from `body` (past front matter) by `schemas`: if schema'd, at
 * most one, valid for its `puni.<kind>/<version>`, one if required; misopened: invalid, not absent.
 */
export function readRecordData(
  kind: PuniRecordKind,
  body: string,
  schemas: PuniRecordDataSchemas,
): PuniRecordDataReading {
  const known = schemas[kind];
  if (known === undefined) return { kind: 'none' };
  const byName = new Map(
    Object.entries(known.versions).map(([version, schema]) => [nameSchema(kind, version), schema]),
  );
  return readRecordFence(body, 'puni-data', known.presence, (value) => {
    const name = isRecord(value) ? value['schema'] : undefined;
    const schema = typeof name === 'string' ? byName.get(name) : undefined;
    if (schema === undefined) {
      const names = [...byName.keys()].join(', ');
      return { problem: `has a puni-data block whose schema is not one of ${names}` };
    }
    const document = schema(value);
    return document instanceof arktype.errors
      ? { problem: `has an invalid puni-data block: ${document.summary}` }
      : { document };
  });
}
