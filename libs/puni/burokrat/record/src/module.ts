import { recordDataSchemas } from '@puni-monorepo/shared-records';
import { DiBag } from 'di-bag';
import { createCandidateGit } from './candidate-git.resource';
import { createCandidateServices } from './candidate-services.feature';
import { createRemoteRecords } from './remote-records.resource';
import { createRecordServices } from './record-services.feature';

export const burokratRecordModule = DiBag.createBuilder()
  .withServices({
    burokratRecordServices: createRecordServices(recordDataSchemas),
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
