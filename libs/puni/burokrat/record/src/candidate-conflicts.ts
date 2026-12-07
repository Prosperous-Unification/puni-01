import {
  readRecordBody,
  recordDataSchemas,
  type PuniRecordRef,
  referToRecord,
} from '@puni-monorepo/shared-records';
import type { PuniDocumentLinks, PuniRecordFileText } from './candidate-document';
import { judgeOutcome } from './listed-record';

/** The records of a repository, and the paths of those another one supersedes. */
export interface PuniRecordsReading {
  readonly records: readonly PuniRecordFileText[];
  readonly superseded: ReadonlySet<string>;
}

/** What has become of the record `ref` names, as a conflict says it; nothing when it is as it was. */
function judgeNeeded(
  { path, digest }: PuniRecordRef,
  record: PuniRecordFileText | undefined,
  superseded: ReadonlySet<string>,
): string | undefined {
  if (record === undefined) return 'is gone';
  if (readRecordBody(record.text) === undefined) return 'has changed';
  if (referToRecord(path, record.text).digest !== digest) return 'has changed';
  if (superseded.has(path)) return 'is superseded';
  const outcome = judgeOutcome(record.file, record.text, recordDataSchemas);
  return outcome === 'in-force' ? undefined : 'is not in force';
}

/**
 * Why a record with `links` that supersedes `predecessors` cannot come into force in a repository: a
 * record it needs is gone, changed or no longer current. Empty when it can.
 */
export function listConflicts(
  { records, superseded }: PuniRecordsReading,
  { inputs }: PuniDocumentLinks,
  predecessors: readonly PuniRecordRef[],
): readonly string[] {
  const conflicts = new Set<string>();
  const byPath = new Map(records.map((record) => [record.file.name, record]));
  for (const ref of [...inputs, ...predecessors]) {
    const problem = judgeNeeded(ref, byPath.get(ref.path), superseded);
    if (problem !== undefined) conflicts.add(`${ref.path} ${problem}`);
  }
  return [...conflicts];
}
