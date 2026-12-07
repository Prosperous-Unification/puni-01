import { DiBag } from 'di-bag';
import { createRunServices } from './run-services.feature';

export const dashRunModule = DiBag.createBuilder()
  .withServices({ dashRunServices: createRunServices })
  .buildModule({
    exportedServiceKeys: ['dashRunServices'],
    moduleLabel: 'puni-dash-run',
  });
