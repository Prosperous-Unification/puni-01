import { DiBag } from 'di-bag';
import { createRunServices } from './run-services.feature';

/** The services of `puni dash run log`; the records module supplies the record filing. */
export const dashRunModule = DiBag.createBuilder()
  .withServices({ dashRunServices: createRunServices })
  .buildModule({
    exportedServiceKeys: ['dashRunServices'],
    moduleLabel: 'puni-dash-run',
  });
