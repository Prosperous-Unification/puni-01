import { isRecord, parseFrontMatter } from '@puni-monorepo/shared-checkout';
import {
  formatRecord,
  readRecordBody,
  readRecordData,
  readRecordFields,
  recordDataSchemas,
  type PuniRecordFile,
  type PuniRecordRef,
  type PuniRecordFileInput,
  type PuniPlanningDocument,
} from '@puni-monorepo/shared-records';
import { canonicalJson } from '@puni-monorepo/shared-workflow';
import { isDeadOutcome } from './listed-record';

/** The kind of record a planning run files. */
export type PuniPlanningRecordKind = 'plan';

/** A record file with its text. */
export interface PuniRecordFileText {
  readonly file: PuniRecordFile;
  readonly text: string;
}

/** What a document says of a record's links; a record that never came into force has none. */
export interface PuniDocumentLinks {
  /** Records it was made from, each of which must still be what it was. */
  readonly inputs: readonly PuniRecordRef[];
  /** The records it supersedes. */
  readonly supersedes?: readonly PuniRecordRef[] | undefined;
}

/** The kind of record `document` is the data of, or none. */
export function kindOf(document: PuniPlanningDocument): PuniPlanningRecordKind | undefined {
  return /^puni\.plan\//u.test(document.schema) ? 'plan' : undefined;
}

/** The {@link PuniDocumentLinks} of `document`. */
export function linksOf(document: PuniPlanningDocument): PuniDocumentLinks {
  if (isDeadOutcome(document.outcome)) return { inputs: [] };
  return { inputs: [], supersedes: document.replaces };
}

/** The data of `record`, if it holds valid data. */
export function readDocument({
  file,
  text,
}: PuniRecordFileText): Record<string, unknown> | undefined {
  const held = readRecordData(file.kind, readRecordBody(text) ?? '', recordDataSchemas);
  return held.kind === 'document' && isRecord(held.document) ? held.document : undefined;
}

/** `body` with `document` after it, as the record's one data block. */
export function renderBody(body: string, document: object): string {
  const json = JSON.stringify(document, null, 2);
  return `${body.trimEnd()}\n\n\`\`\`json puni-data\n${json}\n\`\`\`\n`;
}

/**
 * `body` with what comes between its heading and its first section, which says how its run ended,
 * replaced by `opening`.
 */
function reopenBody(body: string, opening: string): string {
  const [heading = ''] = /^# .*/u.exec(body) ?? [];
  const section = /^## /mu.exec(body);
  const sections = section === null ? '' : body.slice(section.index).trimEnd();
  return [heading, opening, sections].filter((part) => part !== '').join('\n\n');
}

/**
 * The body of `request` filed as a conflict, which opens with that and why, as its data says too. Its
 * sections, and so its draft and reviews, are kept.
 */
export function renderConflict(
  { body, document }: Pick<PuniRecordFileInput, 'body' | 'document'>,
  conflicts: readonly string[],
): string {
  const reason = conflicts.join('; ');
  const kept = Object.entries(document).filter(([key]) => key !== 'acceptance');
  const kind = kindOf(document) ?? 'record';
  const opening = `The ${kind} ended \`conflict\`: ${reason}. It supersedes nothing.`;
  return renderBody(reopenBody(body, opening), {
    ...Object.fromEntries(kept),
    outcome: 'conflict',
    reason,
  });
}

/** The paths of the records `document` pins and was made from; none when it never came into force. */
export function listInputs(document: PuniPlanningDocument): readonly string[] {
  if (isDeadOutcome(document.outcome)) return [];
  return [...new Set(linksOf(document).inputs.map(({ path }) => path))];
}

/** The front-matter keys that change once a record is filed, or with who files it and when. */
const changingKeys: readonly string[] = [
  'superseded-by',
  'status',
  'prev-status',
  'status-changed-at',
  'status-changed-by',
  'created-by',
  'updated-at',
  'updated-by',
];

/**
 * What `text` of a record says without its data and the {@link changingKeys}. A plan is dated by the
 * day it was made.
 */
function wordsOf(text: string): string {
  const frontMatter = parseFrontMatter(text);
  const fields = 'fields' in frontMatter ? frontMatter.fields : [];
  const said = fields
    .filter(({ key }) => !changingKeys.includes(key))
    .map(({ key, value }) => (key === 'created-at' ? ['date', value.slice(0, 10)] : [key, value]));
  const body = (readRecordBody(text) ?? '').replace(/```json puni-data\n[^]*?\n```/u, '');
  return JSON.stringify([said, body]);
}

/**
 * Whether `text`, a record holding the data `held`, is what `request` files: its front matter, its
 * Markdown and its data, or those of the conflict `held` says it became.
 */
function isFilingOf(text: string, held: Record<string, unknown>, request: PuniRecordFileInput) {
  const { document, body, predecessors } = request;
  const isConflict = held['outcome'] === 'conflict' && document.outcome !== 'conflict';
  const filed = isConflict
    ? renderConflict(request, [String(held['reason'])])
    : renderBody(body, document);
  const superseded = isDeadOutcome(held['outcome']) ? [] : predecessors;
  const kind = kindOf(document) ?? 'plan';
  const expected = formatRecord(
    readRecordFields({
      ...request,
      kind,
      supersedes:
        superseded.length === 0 ? undefined : superseded.map(({ path }) => path).join(', '),
      // A record filed with a status was written in YAML, as the records service writes them.
      isYaml: hasStatusField(text),
    }),
    filed,
  );
  const wanted = readDocument({ file: { path: '', kind, name: '' }, text: expected });
  return (
    wanted !== undefined &&
    canonicalJson(JSON.parse(JSON.stringify(wanted))) ===
      canonicalJson(JSON.parse(JSON.stringify(held))) &&
    wordsOf(text) === wordsOf(expected)
  );
}

/** Whether the front matter of `text` holds a `status`, as a record filed since statuses does. */
function hasStatusField(text: string): boolean {
  const frontMatter = parseFrontMatter(text);
  return 'fields' in frontMatter && frontMatter.fields.some(({ key }) => key === 'status');
}

/** The record of `kind` that the run of `request` filed, its data, and whether it is this filing. */
export function findOwn(
  records: readonly PuniRecordFileText[],
  kind: PuniPlanningRecordKind,
  request: PuniRecordFileInput,
):
  | {
      readonly record: PuniRecordFileText;
      readonly held: Record<string, unknown>;
      readonly same: boolean;
    }
  | undefined {
  for (const record of records) {
    const held = record.file.kind === kind ? readDocument(record) : undefined;
    const run = held?.['run'];
    if (held === undefined || !isRecord(run) || run['id'] !== request.document.run.id) continue;
    return { record, held, same: isFilingOf(record.text, held, request) };
  }
  return undefined;
}
