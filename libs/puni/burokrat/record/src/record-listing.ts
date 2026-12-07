import type { PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import type { PuniRecordDataSchemas, PuniRecordsCatalog } from '@puni-monorepo/shared-records';
import { defectCall } from '@puni-monorepo/shared-service';
import type { PuniListedRecord, PuniRecordListInput } from './contract';
import { judgeOutcome, readListedRecord } from './listed-record';
import { readSupersessions } from './supersessions';

/**
 * The records `input` asks for of the records checkout `files`, sorted by path, their data blocks
 * read by `schemas`. Records that cannot be read are thrown together as `PuniServiceCallDefective`, each named
 * with what is wrong, so no list silently lacks one; a data block is read only to judge whether a
 * record not superseded is current, and so are the supersessions, of which one that only one of its
 * two records names is a defect.
 */
export function listRecords(
  recordsCatalog: PuniRecordsCatalog,
  files: PuniCheckoutFiles,
  schemas: PuniRecordDataSchemas,
  { kind, current = false }: PuniRecordListInput,
): readonly PuniListedRecord[] {
  const listed: PuniListedRecord[] = [];
  const unreadable: string[] = [];
  const blame = (path: string, problems: readonly string[]) => {
    unreadable.push(...problems.map((problem) => `${path} ${problem}`));
  };
  const recordFiles = recordsCatalog.list(files);
  const supersessions = readSupersessions(
    current
      ? recordFiles.map((file) => ({
          path: file.name,
          text: files.readText(file.path),
          isListed: file.kind === kind,
        }))
      : [],
  );
  for (const file of recordFiles) {
    if (file.kind !== kind) continue;
    const text = files.readText(file.path);
    const reading = readListedRecord(file, text);
    if (reading.kind === 'unreadable') {
      blame(file.path, reading.problems);
      continue;
    }
    if (current) {
      if (supersessions.superseded.has(file.name)) continue;
      const outcome = judgeOutcome(file, text, schemas);
      if (outcome === 'dead') continue;
      if (outcome !== 'in-force') {
        blame(file.path, outcome.problems);
        continue;
      }
    }
    listed.push(reading.record);
  }
  unreadable.push(...supersessions.problems);
  return unreadable.length === 0
    ? listed
    : defectCall(
        `${unreadable.join('; ')}; fix: correct each record named, in the records repository`,
      );
}
