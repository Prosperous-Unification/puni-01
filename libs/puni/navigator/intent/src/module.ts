import { DiBag } from 'di-bag';
import { createIntentRunServices, createIntentServices } from './intent-services.feature';

/** The services of `puni navigator intent advance`, and what starts an intent. */
export const navigatorIntentModule = DiBag.createBuilder()
  .withServices({
    navigatorIntentServices: createIntentServices,
    navigatorIntentRunServices: createIntentRunServices,
  })
  .buildModule({
    exportedServiceKeys: ['navigatorIntentServices', 'navigatorIntentRunServices'],
    moduleLabel: 'puni-navigator-intent',
  });
