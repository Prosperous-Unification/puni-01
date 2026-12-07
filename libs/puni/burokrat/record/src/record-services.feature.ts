import { type PuniRecordDataSchemas, recordKinds } from '@puni-monorepo/shared-records';
import { refuseCall, type PuniServiceTable, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniRecordCommandSignatures, PuniRecordRequirements } from './contract';
import { listRecords } from './record-listing';
import { recordStatus } from './record-status';

/**
 * The services of the record group, reading data blocks by `schemas`. `burokrat record list`
 * answers the records of a kind, sorted by path, in the working tree of the records repository of
 * the pair found from the call's workspace root, as {@link listRecords} says. A kind that is none is
 * thrown as `PuniServiceCallRefused`, and a repository that cannot be read as the checkout's defect.
 */
export function recordServicesOver(schemas: PuniRecordDataSchemas) {
  return ({
    checkoutRegistry,
    checkoutFiles,
    recordsCatalog,
  }: Omit<
    PuniRecordRequirements,
    'recordsCheck'
  >): PuniServiceTable<PuniRecordCommandSignatures> => ({
    'burokrat record status': recordStatus({ checkoutRegistry, checkoutFiles, recordsCatalog }),
    'burokrat record list': serviceOf('burokrat record list', (root, { kind, current = false }) => {
      if (!recordKinds.includes(kind)) {
        return refuseCall(`kind ${JSON.stringify(kind)} is not one of ${recordKinds.join(', ')}`);
      }
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      const files = checkoutFiles.open(repository.root, repository.type);
      return listRecords(recordsCatalog, files, schemas, { kind, current });
    }),
  });
}
