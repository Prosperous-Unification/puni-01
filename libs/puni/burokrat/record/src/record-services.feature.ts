import {
  type PuniRecordDataSchemas,
  PuniRecordKindUnpinned,
  recordKinds,
  requireKindAt,
} from '@puni-monorepo/shared-records';
import { refuseCall, type PuniServiceTable, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniRecordCommandSignatures, PuniRecordRequirements } from './contract';
import { listRecords } from './record-listing';
import { migrateRecords } from './record-migrate';
import { createRecordStatusService } from './record-status';
import { listFiledVersions } from './record-versions';

export function createRecordServices(schemas: PuniRecordDataSchemas) {
  return ({
    checkoutRegistry,
    checkoutFiles,
    recordsCatalog,
  }: Omit<
    PuniRecordRequirements,
    'recordsCheck'
  >): PuniServiceTable<PuniRecordCommandSignatures> => ({
    'burokrat record status': createRecordStatusService({
      checkoutRegistry,
      checkoutFiles,
      recordsCatalog,
    }),
    'burokrat record list': serviceOf('burokrat record list', (root, { kind, current = false }) => {
      if (!recordKinds.includes(kind)) {
        return refuseCall(`kind ${JSON.stringify(kind)} is not one of ${recordKinds.join(', ')}`);
      }
      const found = checkoutRegistry.locate(root);
      const pinned = checkoutRegistry.resolve(found, 'system-state').registry.rulesVersion;
      try {
        requireKindAt(kind, pinned);
      } catch (caught) {
        if (caught instanceof PuniRecordKindUnpinned) return refuseCall(caught.message);
        throw caught;
      }
      const repository = checkoutRegistry.resolve(found, 'system-records');
      const files = checkoutFiles.open(repository.root, repository.type);
      return listRecords(recordsCatalog, files, schemas, { kind, current });
    }),
    'burokrat record versions': serviceOf('burokrat record versions', (root) => {
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      return listFiledVersions(
        recordsCatalog,
        checkoutFiles.open(repository.root, repository.type),
      );
    }),
    'burokrat record migrate': serviceOf('burokrat record migrate', (root, migration) => {
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      const files = checkoutFiles.open(repository.root, repository.type);
      return migrateRecords(recordsCatalog, files, schemas, migration);
    }),
  });
}
