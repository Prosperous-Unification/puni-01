import { DiBag } from 'di-bag';
import { createCiServices } from './ci-services.feature';
import { createTreeVersions } from './tree-versions.resource';

export const dashCiModule = DiBag.createBuilder()
  .withServices({ ciTreeVersions: createTreeVersions })
  .withServices({ dashCiServices: createCiServices })
  .buildModule({
    exportedServiceKeys: ['dashCiServices'],
    moduleLabel: 'puni-dash-ci',
  });
