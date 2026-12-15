import { DiBag } from 'di-bag';
import type { PuniEmailSender } from '@puni-monorepo/user-platform-ports';
import type { PuniEmailSettings } from './contract';
import { userPlatformEmailModule } from './module';

declare const emailSettings: PuniEmailSettings;

DiBag.createBuilder()
  .withInstalledModules([userPlatformEmailModule])
  .withServices({
    emailSettings: DiBag.providerWithLifetime({
      provider: () => emailSettings,
      lifetime: 'singleton:one-per-container-tree',
    }),
    exported: ({ emailSender }: { emailSender: PuniEmailSender }) => emailSender,
  })
  .verifyGraphAtCompileTime() satisfies void;
