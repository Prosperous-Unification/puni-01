import { DiBag } from 'di-bag';
import { createNxProjectSource } from './nx-projects.resource';

export const nxModule = DiBag.createBuilder()
  .withServices({ nxProjectSource: createNxProjectSource })
  .buildModule({ exportedServiceKeys: ['nxProjectSource'], moduleLabel: 'puni-shared-nx' });
