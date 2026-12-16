import { defineException } from 'application-exception';

export const PuniUiKitTokenUnreadable = defineException({
  tag: 'puni/ui-kit/TokenUnreadable',
  message: ({ declaration, reason }: { declaration: string; reason: string }) =>
    `readPuniTokens cannot read the theme declaration ${declaration}: ${reason}`,
});
