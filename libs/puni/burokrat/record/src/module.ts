import { recordDataSchemas } from '@puni-monorepo/shared-records';
import { DiBag } from 'di-bag';
import { createCandidateGit } from './candidate-git.resource';
import { createCandidateServices } from './candidate-services.feature';
import { createRemoteRecords } from './remote-records.resource';
import { recordServicesOver } from './record-services.feature';

/**
 * The services of `puni burokrat record`, those that file a run's record, and the records of a remote; the host supplies
 * `git` and `clock`, the checkout module `checkoutRegistry` and `checkoutFiles`, the records module
 * `recordsCatalog`, and the check module `recordsCheck`.
 */
export const burokratRecordModule = DiBag.createBuilder()
  .withServices({
    burokratRecordServices: recordServicesOver(recordDataSchemas),
    candidateGit: createCandidateGit,
  })
  .withServices({
    burokratCandidateServices: createCandidateServices,
    remoteRecords: createRemoteRecords,
  })
  .buildModule({
    exportedServiceKeys: ['burokratRecordServices', 'burokratCandidateServices', 'remoteRecords'],
    moduleLabel: 'puni-burokrat-record',
  });
