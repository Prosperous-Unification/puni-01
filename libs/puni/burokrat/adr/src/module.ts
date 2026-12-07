import { DiBag } from 'di-bag';
import { createAdrServices } from './adr-services.feature';

export const burokratAdrModule = DiBag.createBuilder()
  .withServices({ burokratAdrServices: createAdrServices })
  .buildModule({
    exportedServiceKeys: ['burokratAdrServices'],
    moduleLabel: 'puni-burokrat-adr',
  });
