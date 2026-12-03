import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  readRecordBody,
  recordDataSchemas,
  type RecordRef,
  referToRecord,
} from '@puni-monorepo/shared-records';
import { type DocumentLinks, readDocument, type ReadRecord } from './candidate-document';
import { judgeOutcome } from './listed-record';

/** The records of a repository, and the paths of those another one supersedes. */
export interface RecordsReading {
  readonly records: readonly ReadRecord[];
  readonly superseded: ReadonlySet<string>;
}

/** Whether the data of `record` names `path` in its `replaces`. */
function replaces(record: ReadRecord, path: string): boolean {
  const replaced = readDocument(record)?.['replaces'];
  return (
    Array.isArray(replaced) &&
    replaced.some((ref: unknown) => isRecord(ref) && ref['path'] === path)
  );
}

/** What has become of the record `ref` names, as a conflict says it; nothing when it is as it was. */
function judgeNeeded(
  { path, digest }: RecordRef,
  record: ReadRecord | undefined,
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
 * record it needs is gone, changed or no longer current, the one it promotes does not allow that, or
 * another current intent claims a plan it claims. Empty when it can. `unreadable` names the intents
 * whose claims cannot be read, so that nobody can say.
 */
export function listConflicts(
  { records, superseded }: RecordsReading,
  { inputs, promotes, claims }: DocumentLinks,
  predecessors: readonly RecordRef[],
): { readonly conflicts: readonly string[]; readonly unreadable: readonly string[] } {
  const conflicts = new Set<string>();
  const byPath = new Map(records.map((record) => [record.file.path, record]));
  for (const ref of [
    ...(promotes === undefined ? [] : [promotes.ref]),
    ...inputs,
    ...predecessors,
  ]) {
    const problem = judgeNeeded(ref, byPath.get(ref.path), superseded);
    if (problem !== undefined) conflicts.add(`${ref.path} ${problem}`);
  }
  const promoted = promotes === undefined ? undefined : byPath.get(promotes.ref.path);
  if (promotes !== undefined && promoted !== undefined) {
    const isFit =
      promoted.file.kind === promotes.kind &&
      readDocument(promoted)?.['outcome'] === promotes.outcome;
    if (!isFit) conflicts.add(`${promotes.ref.path} is no ${promotes.outcome} ${promotes.kind}`);
  }
  const unreadable: string[] = [];
  const replacedHere = new Set(predecessors.map(({ path }) => path));
  for (const record of claims.length === 0 ? [] : records) {
    const { path, kind } = record.file;
    if (kind !== 'intent' || superseded.has(path) || replacedHere.has(path)) continue;
    const outcome = judgeOutcome(record.file, record.text, recordDataSchemas);
    if (outcome === 'dead') continue;
    if (outcome !== 'in-force') unreadable.push(`${path} ${outcome.problems.join('; ')}`);
    for (const claim of claims) {
      if (replaces(record, claim.path)) conflicts.add(`${claim.path} is claimed by ${path}`);
    }
  }
  return { conflicts: [...conflicts], unreadable };
}
