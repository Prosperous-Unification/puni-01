import { DiBag } from 'di-bag';
import { createIntentServices } from './intent-services.feature';

/** The service of `puni navigator intent advance`. */
export const navigatorIntentModule = DiBag.createBuilder()
  .withServices({ navigatorIntentServices: createIntentServices })
  .buildModule({
    exportedServiceKeys: ['navigatorIntentServices'],
    moduleLabel: 'puni-navigator-intent',
  });
