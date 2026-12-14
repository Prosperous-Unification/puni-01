import { DiBag } from 'di-bag';
import { createBrowserTests } from './browser-tests.resource';
import { createDesignApp } from './design-app.resource';
import { createKitWorkspace } from './kit-workspace.resource';
import { createUiServices } from './ui-services.feature';

export const dashUiModule = DiBag.createBuilder()
  .withServices({
    kitWorkspace: createKitWorkspace,
    browserTests: createBrowserTests,
    designApp: createDesignApp,
  })
  .withServices({ dashUiServices: createUiServices })
  .buildModule({
    exportedServiceKeys: ['dashUiServices'],
    moduleLabel: 'puni-dash-ui',
  });
