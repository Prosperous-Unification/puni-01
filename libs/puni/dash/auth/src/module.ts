import { DiBag } from 'di-bag';
import { createAuthServices } from './auth-services.feature';
import { createAuthWaits } from './auth-waits.resource';

export const dashAuthModule = DiBag.createBuilder()
  .withServices({ authWaits: createAuthWaits })
  .withServices({ dashAuthServices: createAuthServices })
  .buildModule({
    exportedServiceKeys: ['dashAuthServices'],
    moduleLabel: 'puni-dash-auth',
  });
