import { recordDataSchemas } from '@puni-monorepo/shared-records';
import { DiBag } from 'di-bag';
import { recordServicesOver } from './record-services.feature';

/**
 * The services of `puni burokrat record`; the checkout module supplies `checkoutRegistry` and
 * `checkoutFiles`, and the records module `recordsCatalog`.
 */
export const burokratRecordModule = DiBag.createBuilder()
  .withServices({ burokratRecordServices: recordServicesOver(recordDataSchemas) })
  .buildModule({
    exportedServiceKeys: ['burokratRecordServices'],
    moduleLabel: 'puni-burokrat-record',
  });
