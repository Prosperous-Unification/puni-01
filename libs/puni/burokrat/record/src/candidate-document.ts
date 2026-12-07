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

export type PuniPlanningRecordKind = 'inspection' | 'intent' | 'plan';

export interface PuniRecordFileText {
  readonly file: PuniRecordFile;
  readonly text: string;
}

export interface PuniRecordPromotion {
  readonly ref: PuniRecordRef;
  readonly kind: PuniPlanningRecordKind;
  readonly outcome: string;
}

export interface PuniDocumentLinks {
  readonly inputs: readonly PuniRecordRef[];
  readonly promotes?: PuniRecordPromotion | undefined;
  readonly claims: readonly PuniRecordRef[];
  readonly supersedes?: readonly PuniRecordRef[] | undefined;
}

export function kindOf(document: PuniPlanningDocument): PuniPlanningRecordKind | undefined {
  const named = /^puni\.(\w+)\//u.exec(document.schema)?.[1];
  return (['inspection', 'intent', 'plan'] as const).find((kind) => kind === named);
}

export const promotingOutcomes = { inspection: 'concluded', intent: 'accepted' } as const;

export function linksOf(document: PuniPlanningDocument): PuniDocumentLinks {
  if (isDeadOutcome(document.outcome)) return { inputs: [], claims: [] };
  switch (document.schema) {
    case 'puni.inspection/1':
      return {
        inputs: [...document.reconciles, ...document.groups.flatMap(({ sources }) => sources)],
        claims: [],
        supersedes: document.supersedes,
      };
    case 'puni.intent/1':
      return {
        inputs: document.replaces,
        promotes: {
          ref: document.derivedFrom,
          kind: 'inspection',
          outcome: promotingOutcomes.inspection,
        },
        claims: document.replaces,
      };
    case 'puni.plan/2':
    case 'puni.plan/3':
    case 'puni.plan/4':
    case 'puni.plan/5':
    case 'puni.plan/6':
      return { inputs: [], claims: [], supersedes: document.replaces };
    case 'puni.plan/1':
      return {
        inputs: [],
        promotes: { ref: document.derivedFrom, kind: 'intent', outcome: promotingOutcomes.intent },
        claims: [],
        supersedes: document.replaces,
      };
  }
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
    ...(document.schema === 'puni.inspection/1' ? { conflict: reason } : {}),
  });
}

export function listInputs(document: PuniPlanningDocument): readonly string[] {
  if (isDeadOutcome(document.outcome)) return [];
  const { inputs, promotes, claims } = linksOf(document);
  const refs = [...inputs, ...claims, ...(promotes === undefined ? [] : [promotes.ref])];
  if (document.schema === 'puni.inspection/1') {
    if (document.carriedFrom !== undefined) refs.push(document.carriedFrom);
  }
  return [...new Set(refs.map(({ path }) => path))];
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
