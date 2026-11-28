import { DiBag } from 'di-bag';
import { createAdrServices } from './adr-services.feature';

/** The services of `puni burokrat adr add`; the records module supplies the record filing. */
export const burokratAdrModule = DiBag.createBuilder()
  .withServices({ burokratAdrServices: createAdrServices })
  .buildModule({
    exportedServiceKeys: ['burokratAdrServices'],
    moduleLabel: 'puni-burokrat-adr',
  });
