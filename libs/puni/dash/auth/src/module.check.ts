import { DiBag } from 'di-bag';
import type { PuniAuthWaitsRequirements } from './auth-waits.resource';
import type { PuniDashAuthRequirements } from './contract';
import { dashAuthModule } from './module';

declare const requirements: PuniDashAuthRequirements & PuniAuthWaitsRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashAuthModule])
  .withServices({
    authDeviceClient: () => requirements.authDeviceClient,
    authKeyFiles: () => requirements.authKeyFiles,
    authCredentialFiles: () => requirements.authCredentialFiles,
    authPrompt: () => requirements.authPrompt,
    timers: () => requirements.timers,
  })
  .verifyGraphAtCompileTime() satisfies void;
