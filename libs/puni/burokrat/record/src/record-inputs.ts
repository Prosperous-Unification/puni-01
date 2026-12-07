import {
  judgeIntentDocument,
  nameRecord,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniRecordRef,
  referToRecord,
} from '@puni-monorepo/shared-records';
import { refuseCall } from '@puni-monorepo/shared-service';
import { listConflicts, type PuniRecordsReading } from './candidate-conflicts';
import { promotingOutcomes, readDocument } from './candidate-document';
import type { PuniHeldRecord, PuniRunSourceRecord, PuniRunSourceRecordInput } from './contract';

/** The plans the intent `document` claims; an inspection claims none. */
function claimedBy(document: unknown): readonly PuniRecordRef[] {
  const judged = judgeIntentDocument(document);
  return 'problem' in judged ? [] : judged.document.replaces;
}

/** The record of `reading` that `ref` names, with the data it holds. */
function holding({ records }: PuniRecordsReading, ref: PuniRecordRef): PuniHeldRecord {
  const record = records.find(({ file }) => file.name === nameRecord(ref.path));
  const document = record === undefined ? undefined : readDocument(record);
  return { ref, ...(document === undefined ? {} : { document }) };
}

/**
 * The record of `kind` at `path`, when another can be made from it: it is current, and what it holds
 * allows that, by the rules that judge that other one when it is filed. With it, the plans it claims, as they are there. Any other is refused by name.
 */
export function readInput(
  reading: PuniRecordsReading,
  { kind, path }: Pick<PuniRunSourceRecordInput, 'kind' | 'path'>,
): PuniRunSourceRecord {
  const record = reading.records.find(({ file }) => file.name === nameRecord(path));
  if (record === undefined) {
    return refuseCall(`the records remote has no record ${path}; name one of the kind ${kind}`);
  }
  if (record.file.kind !== kind) {
    return refuseCall(`${path} is a record of the kind ${record.file.kind}, not ${kind}`);
  }
  const held = readRecordData(kind, readRecordBody(record.text) ?? '', recordDataSchemas);
  if (held.kind !== 'document') {
    const problems = held.kind === 'invalid' ? held.problems.join('; ') : 'holds no data';
    return refuseCall(`${path} ${problems}`);
  }
  const ref = referToRecord(record.file.name, record.text);
  const promotes = { ref, kind, outcome: promotingOutcomes[kind] };
  const links = { inputs: [], claims: [], promotes };
  const claims = claimedBy(held.document);
  const { conflicts } = listConflicts(reading, links, claims);
  return conflicts.length > 0
    ? refuseCall(conflicts.join('; '))
    : {
        ref,
        document: held.document,
        claims: claims.map((claim) => holding(reading, claim)),
      };
}
