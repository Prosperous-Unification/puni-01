import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type RecordFile,
  type RecordRef,
} from '@puni-monorepo/shared-records';
import { canonicalJson } from '@puni-monorepo/shared-workflow';
import type { CandidateRequest, PlanningDocument } from './contract';
import { isDeadOutcome } from './listed-record';

/** The kinds of record a planning run files. */
export type PlanningKind = 'inspection' | 'intent' | 'plan';

/** A record file with its text. */
export interface ReadRecord {
  readonly file: RecordFile;
  readonly text: string;
}

/** The record a document promotes, and what it must be to allow that. */
export interface Promotion {
  readonly ref: RecordRef;
  readonly kind: PlanningKind;
  readonly outcome: string;
}

/** What a document says of a record's links; a record that never came into force has none. */
export interface DocumentLinks {
  /** Records it was made from, each of which must still be what it was. */
  readonly inputs: readonly RecordRef[];
  readonly promotes?: Promotion | undefined;
  /** The plans an intent claims, which no other current intent may claim. */
  readonly claims: readonly RecordRef[];
  /** The records it supersedes, where the document says so; an intent's does not. */
  readonly supersedes?: readonly RecordRef[] | undefined;
}

/** The kind of record `document` is the data of, or none. */
export function kindOf(document: PlanningDocument): PlanningKind | undefined {
  const named = /^puni\.(\w+)\//u.exec(document.schema)?.[1];
  return (['inspection', 'intent', 'plan'] as const).find((kind) => kind === named);
}

/** The {@link DocumentLinks} of `document`. */
export function linksOf(document: PlanningDocument): DocumentLinks {
  if (isDeadOutcome(document.outcome)) return { inputs: [], claims: [] };
  switch (document.schema) {
    case 'puni.inspection/1':
      return {
        inputs: document.groups.flatMap(({ sources }) => sources),
        claims: [],
        supersedes: document.supersedes,
      };
    case 'puni.intent/1':
      return {
        inputs: document.replaces,
        promotes: { ref: document.derivedFrom, kind: 'inspection', outcome: 'concluded' },
        claims: document.replaces,
      };
    case 'puni.plan/1':
      return {
        inputs: [],
        promotes: { ref: document.derivedFrom, kind: 'intent', outcome: 'accepted' },
        claims: [],
        supersedes: document.replaces,
      };
  }
}

/** The data of `record`, if it holds valid data. */
export function readDocument({ file, text }: ReadRecord): Record<string, unknown> | undefined {
  const held = readRecordData(file.kind, readRecordBody(text) ?? '', recordDataSchemas);
  return held.kind === 'document' && isRecord(held.document) ? held.document : undefined;
}

/** `body` with `document` after it, as the record's one data block. */
export function renderBody(body: string, document: object): string {
  const json = JSON.stringify(document, null, 2);
  return `${body.trimEnd()}\n\n\`\`\`json puni-data\n${json}\n\`\`\`\n`;
}

/** The body of `request` filed as a conflict, whose text and data say so and why. */
export function renderConflict(
  { body, document }: Pick<CandidateRequest, 'body' | 'document'>,
  conflicts: readonly string[],
): string {
  const reason = conflicts.join('; ');
  const kept = Object.entries(document).filter(([key]) => key !== 'acceptance');
  return renderBody(`${body.trimEnd()}\n\n## Conflict\n\nIt supersedes nothing: ${reason}.`, {
    ...Object.fromEntries(kept),
    outcome: 'conflict',
    reason,
    ...(document.schema === 'puni.inspection/1' ? { conflict: reason } : {}),
  });
}

/** What of `document` is the same whether it is filed as a conflict or not. */
function identityOf(document: object): string {
  const varies = ['acceptance', 'outcome', 'reason', 'conflict'];
  const kept = Object.entries(document).filter(([key]) => !varies.includes(key));
  return canonicalJson(JSON.parse(JSON.stringify(Object.fromEntries(kept))));
}

/** The record of `kind` that the run of `document` filed, its data, and whether that is `document`'s. */
export function findOwn(
  records: readonly ReadRecord[],
  kind: PlanningKind,
  document: PlanningDocument,
):
  | { readonly record: ReadRecord; readonly held: Record<string, unknown>; readonly same: boolean }
  | undefined {
  for (const record of records) {
    const held = record.file.kind === kind ? readDocument(record) : undefined;
    const run = held?.['run'];
    if (held === undefined || !isRecord(run) || run['id'] !== document.run.id) continue;
    return { record, held, same: identityOf(held) === identityOf(document) };
  }
  return undefined;
}
