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

function claimedBy(document: unknown): readonly PuniRecordRef[] {
  const judged = judgeIntentDocument(document);
  return 'problem' in judged ? [] : judged.document.replaces;
}

function holding({ records }: PuniRecordsReading, ref: PuniRecordRef): PuniHeldRecord {
  const record = records.find(({ file }) => file.name === nameRecord(ref.path));
  const document = record === undefined ? undefined : readDocument(record);
  return { ref, ...(document === undefined ? {} : { document }) };
}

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
