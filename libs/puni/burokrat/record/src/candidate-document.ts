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

export type PuniPlanningRecordKind = 'plan';

export interface PuniRecordFileText {
  readonly file: PuniRecordFile;
  readonly text: string;
}

export interface PuniDocumentLinks {
  readonly inputs: readonly PuniRecordRef[];
  readonly supersedes?: readonly PuniRecordRef[] | undefined;
}

export function kindOf(document: PuniPlanningDocument): PuniPlanningRecordKind | undefined {
  return /^puni\.plan\//u.test(document.schema) ? 'plan' : undefined;
}

export function linksOf(document: PuniPlanningDocument): PuniDocumentLinks {
  if (isDeadOutcome(document.outcome)) return { inputs: [] };
  return { inputs: [], supersedes: document.replaces };
}

export function readDocument({
  file,
  text,
}: PuniRecordFileText): Record<string, unknown> | undefined {
  const held = readRecordData(file.kind, readRecordBody(text) ?? '', recordDataSchemas);
  return held.kind === 'document' && isRecord(held.document) ? held.document : undefined;
}

export function renderBody(body: string, document: object): string {
  const json = JSON.stringify(document, null, 2);
  return `${body.trimEnd()}\n\n\`\`\`json puni-data\n${json}\n\`\`\`\n`;
}

function reopenBody(body: string, opening: string): string {
  const [heading = ''] = /^# .*/u.exec(body) ?? [];
  const section = /^## /mu.exec(body);
  const sections = section === null ? '' : body.slice(section.index).trimEnd();
  return [heading, opening, sections].filter((part) => part !== '').join('\n\n');
}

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

export function listInputs(document: PuniPlanningDocument): readonly string[] {
  if (isDeadOutcome(document.outcome)) return [];
  return [...new Set(linksOf(document).inputs.map(({ path }) => path))];
}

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

function wordsOf(text: string): string {
  const frontMatter = parseFrontMatter(text);
  const fields = 'fields' in frontMatter ? frontMatter.fields : [];
  const said = fields
    .filter(({ key }) => !changingKeys.includes(key))
    .map(({ key, value }) => (key === 'created-at' ? ['date', value.slice(0, 10)] : [key, value]));
  const body = (readRecordBody(text) ?? '').replace(/```json puni-data\n[^]*?\n```/u, '');
  return JSON.stringify([said, body]);
}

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

function hasStatusField(text: string): boolean {
  const frontMatter = parseFrontMatter(text);
  return 'fields' in frontMatter && frontMatter.fields.some(({ key }) => key === 'status');
}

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
