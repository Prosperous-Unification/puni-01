import { DiBag } from 'di-bag';
import type { PuniEmailSettings } from './contract';
import { createFileOutbox } from './file-outbox.repository';
import { createSmtpSender } from './smtp.repository';

/** Asks its host for `emailSettings`. */
export const userPlatformEmailModule = DiBag.createBuilder()
  .withServices({
    emailSender: DiBag.providerWithLifetime({
      provider: ({ emailSettings }: { emailSettings: PuniEmailSettings }) =>
        emailSettings.transport === 'smtp'
          ? createSmtpSender(emailSettings)
          : createFileOutbox(emailSettings),
      lifetime: 'singleton:one-per-container-tree',
    }),
  })
  .buildModule({
    exportedServiceKeys: ['emailSender'],
    moduleLabel: 'puni-user-platform-email',
  });
