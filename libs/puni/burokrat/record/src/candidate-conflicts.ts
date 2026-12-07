import { outcomeOf, outcomeSettingsOf } from '@puni-monorepo/shared-inspection';
import { judgeIntentAcceptance } from '@puni-monorepo/shared-intent';
import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  judgeInspectionDocument,
  judgeIntentDocument,
  readRecordBody,
  recordDataSchemas,
  type PuniRecordRef,
  referToRecord,
} from '@puni-monorepo/shared-records';
import {
  type PuniDocumentLinks,
  readDocument,
  type PuniRecordFileText,
} from './candidate-document';
import { judgeOutcome } from './listed-record';

export interface PuniRecordsReading {
  readonly records: readonly PuniRecordFileText[];
  readonly superseded: ReadonlySet<string>;
}

function replaces(record: PuniRecordFileText, path: string): boolean {
  const replaced = readDocument(record)?.['replaces'];
  return (
    Array.isArray(replaced) &&
    replaced.some((ref: unknown) => isRecord(ref) && ref['path'] === path)
  );
}

function isOf(record: PuniRecordFileText, path: string): boolean {
  const held = readDocument(record);
  const from = held?.['derivedFrom'];
  return held?.['outcome'] === 'accepted' && isRecord(from) && from['path'] === path;
}

function judgeClaims(
  intent: PuniRecordFileText,
  predecessors: readonly PuniRecordRef[],
): readonly string[] {
  const held = readDocument(intent)?.['replaces'];
  const claimed: readonly unknown[] = Array.isArray(held) ? held : [];
  const same = (ref: PuniRecordRef, other: unknown) =>
    isRecord(other) && other['path'] === ref.path && other['digest'] === ref.digest;
  const { name: path } = intent.file;
  return [
    ...predecessors
      .filter((ref) => !claimed.some((other) => same(ref, other)))
      .map((ref) => `${ref.path} is not claimed by ${path}`),
    ...claimed
      .filter((other) => !predecessors.some((ref) => same(ref, other)))
      .map(
        (other) =>
          `${isRecord(other) ? String(other['path']) : ''}, which ${path} claims, is not superseded`,
      ),
  ];
}

function judgeEvidence(inspection: PuniRecordFileText): string | undefined {
  const judged = judgeInspectionDocument(readDocument(inspection));
  if ('problem' in judged) return judged.problem;
  const settings = outcomeSettingsOf(judged.document);
  if (settings === undefined) return 'its settings are not those of an inspection';
  const { promotes, reasons } = outcomeOf(judged.document, settings);
  return promotes ? undefined : reasons.join('; ');
}

function judgeAccepted(intent: PuniRecordFileText): string | undefined {
  const judged = judgeIntentDocument(readDocument(intent));
  return 'problem' in judged ? judged.problem : judgeIntentAcceptance(judged.document);
}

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

export function listConflicts(
  { records, superseded }: PuniRecordsReading,
  { inputs, promotes, claims }: PuniDocumentLinks,
  predecessors: readonly PuniRecordRef[],
): { readonly conflicts: readonly string[]; readonly unreadable: readonly string[] } {
  const conflicts = new Set<string>();
  const byPath = new Map(records.map((record) => [record.file.name, record]));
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
    // An intent is promoted by a plan alone.
    else if (promotes.kind === 'intent') {
      const problem = judgeAccepted(promoted);
      if (problem !== undefined) {
        conflicts.add(`${promotes.ref.path} was not accepted as it is: ${problem}`);
      }
      for (const conflict of judgeClaims(promoted, predecessors)) conflicts.add(conflict);
      for (const record of records) {
        const { name: path, kind } = record.file;
        if (kind !== 'plan' || superseded.has(path) || !isOf(record, promotes.ref.path)) continue;
        conflicts.add(`${promotes.ref.path} is already planned by ${path}`);
      }
    } else {
      const problem = judgeEvidence(promoted);
      if (problem !== undefined) {
        conflicts.add(`${promotes.ref.path} does not conclude by its evidence: ${problem}`);
      }
    }
  }
  const unreadable: string[] = [];
  const replacedHere = new Set(predecessors.map(({ path }) => path));
  for (const record of claims.length === 0 ? [] : records) {
    const { name: path, kind } = record.file;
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
