import { type RecordDataSchemas, recordKinds } from '@puni-monorepo/shared-records';
import { defectCall, refuseCall, type Services, serviceOf } from '@puni-monorepo/shared-service';
import type { ListedRecord, RecordLeaves, RecordRequirements } from './contract';
import { judgeOutcome, readListedRecord } from './listed-record';

/**
 * The services of the record group, reading data blocks by `schemas`. `burokrat record list`
 * answers the records of a kind, sorted by path, in the working tree of the records repository of
 * the pair found from the call's workspace root. A kind that is none is thrown as `CallRefused`.
 * Records that cannot be read are thrown together as `CallDefective`, each named with what is
 * wrong, so no list silently lacks one; a data block is read only to judge whether a record not
 * superseded is current. A repository that cannot be read is thrown as the checkout's defect.
 */
export function recordServicesOver(schemas: RecordDataSchemas) {
  return ({
    checkoutRegistry,
    checkoutFiles,
    recordsCatalog,
  }: RecordRequirements): Services<RecordLeaves> => ({
    'burokrat record list': serviceOf('burokrat record list', (root, { kind, current = false }) => {
      if (!recordKinds.includes(kind)) {
        return refuseCall(`kind ${JSON.stringify(kind)} is not one of ${recordKinds.join(', ')}`);
      }
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      const files = checkoutFiles.open(repository.root, repository.type);
      const listed: ListedRecord[] = [];
      const unreadable: string[] = [];
      const blame = (path: string, problems: readonly string[]) => {
        unreadable.push(...problems.map((problem) => `${path} ${problem}`));
      };
      for (const file of recordsCatalog.list(files)) {
        if (file.kind !== kind) continue;
        const text = files.readText(file.path);
        const reading = readListedRecord(file, text);
        if (reading.kind === 'unreadable') {
          blame(file.path, reading.problems);
          continue;
        }
        if (current) {
          if (reading.isSuperseded) continue;
          const outcome = judgeOutcome(file, text, schemas);
          if (outcome === 'dead') continue;
          if (outcome !== 'in-force') {
            blame(file.path, outcome.problems);
            continue;
          }
        }
        listed.push(reading.record);
      }
      return unreadable.length === 0
        ? listed
        : defectCall(
            `${unreadable.join('; ')}; fix: correct each record named, in the records repository`,
          );
    }),
  });
}
