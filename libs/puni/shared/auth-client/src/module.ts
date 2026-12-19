import { DiBag } from 'di-bag';
import { createCredentialFiles } from './credential-file.repository';
import { createDeviceClient } from './device-client.repository';
import { createKeyFiles } from './key-file.repository';

export const authClientModule = DiBag.createBuilder()
  .withServices({
    authDeviceClient: createDeviceClient,
    authKeyFiles: createKeyFiles,
    authCredentialFiles: createCredentialFiles,
  })
  .buildModule({
    exportedServiceKeys: ['authDeviceClient', 'authKeyFiles', 'authCredentialFiles'],
    moduleLabel: 'puni-shared-auth-client',
  });
