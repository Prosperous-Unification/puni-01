import { DiBag } from 'di-bag';
import { createAdrAddCommand } from './adr-add.command';
import { createAdrAddService } from './adr-add.feature';

/** `puni burokrat adr add`; the records module supplies the record filing, the host the call's env. */
export const burokratAdrModule = DiBag.createBuilder()
  .withServices({ burokratAdrAddService: createAdrAddService })
  .withServices({ burokratAdrAddCommand: createAdrAddCommand })
  .buildModule({
    exportedServiceKeys: ['burokratAdrAddCommand', 'burokratAdrAddService'],
    moduleLabel: 'puni-burokrat-adr',
  });
