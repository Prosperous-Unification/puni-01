import {
  type PuniFrontMatter,
  isRecord,
  parseFrontMatter,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-checkout';
import {
  isRecordKey,
  judgeRecordValue,
  readRecordBody,
  readRecordData,
  type PuniRecordDataSchemas,
  type PuniRecordFile,
  recordKeyForms,
  referToRecord,
} from '@puni-monorepo/shared-records';
import type { PuniListedRecord } from './contract';

/** The status of a record that is not in force yet. */
const draftStatus: PuniRecordStatus = '010-draft';

/** The outcomes, in a record's data block, of a record that never came into force. */
const deadOutcomes: readonly unknown[] = ['rejected', 'abandoned', 'conflict'];

/** Whether a record whose data block says `outcome` never came into force. */
export const isDeadOutcome = (outcome: unknown): boolean => deadOutcomes.includes(outcome);

/** A record read for listing, or every reason it cannot be listed. */
export type PuniListedRecordReading =
  | { readonly kind: 'record'; readonly record: PuniListedRecord }
  | { readonly kind: 'unreadable'; readonly problems: readonly string[] };

/** What is wrong with the fields a listing reads in the front matter of `file`. */
function judgeFields(
  file: PuniRecordFile,
  { fields }: Extract<PuniFrontMatter, { fields: unknown }>,
): string[] {
  const dated = fields.some(({ key }) => key === 'created-at') ? 'created-at' : 'date';
  const missing = (['kind', 'title', dated] as const)
    .filter((required) => !fields.some(({ key }) => key === required))
    .map((required) => `has no ${required}; expected ${recordKeyForms[required]}`);
  const invalid = fields.flatMap(({ key, value }) => {
    if (!isRecordKey(key) || !['kind', 'title', dated, 'superseded-by'].includes(key)) return [];
    const problem = judgeRecordValue(file, key, value);
    return problem === undefined ? [] : [`${key} ${problem}; expected ${recordKeyForms[key]}`];
  });
  return [...missing, ...invalid];
}

/** Reads the record `file` holding `text` for listing. */
export function readListedRecord(file: PuniRecordFile, text: string): PuniListedRecordReading {
  const frontMatter = parseFrontMatter(text);
  if ('problem' in frontMatter) {
    return { kind: 'unreadable', problems: ['has front matter that cannot be read'] };
  }
  const { fields } = frontMatter;
  const problems = judgeFields(file, frontMatter);
  if (problems.length > 0) return { kind: 'unreadable', problems };
  const valueOf = (wanted: string) => fields.find(({ key }) => key === wanted)?.value ?? '';
  return {
    kind: 'record',
    record: {
      title: valueOf('title'),
      date: valueOf('date') || valueOf('created-at').slice(0, 10),
      ref: referToRecord(file.name, text),
      path: file.path,
    },
  };
}

/**
 * Whether the record `file` holding `text` can be current, or what is wrong with its data block,
 * read by `schemas`. It is `dead` (not in force) when its status is a draft or its data block says
 * it never came into force. A record with neither a status nor a data block is in force.
 */
export function judgeOutcome(
  file: PuniRecordFile,
  text: string,
  schemas: PuniRecordDataSchemas,
): 'in-force' | 'dead' | { readonly problems: readonly string[] } {
  const frontMatter = parseFrontMatter(text);
  const fields = 'fields' in frontMatter ? frontMatter.fields : [];
  if (fields.some(({ key, value }) => key === 'status' && value === draftStatus)) return 'dead';
  const held = readRecordData(file.kind, readRecordBody(text) ?? '', schemas);
  switch (held.kind) {
    case 'none':
      return 'in-force';
    case 'invalid':
      return { problems: held.problems };
    case 'document': {
      const outcome = isRecord(held.document) ? held.document['outcome'] : undefined;
      return isDeadOutcome(outcome) ? 'dead' : 'in-force';
    }
  }
}
