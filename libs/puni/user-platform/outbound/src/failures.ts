import { defineException } from 'application-exception';

/** It names the host and no address or path: the first maps a private network, the second may hold a secret. */
export const PuniOutboundRefused = defineException({
  tag: 'puni/user-platform-outbound/OutboundRefused',
  message: ({ host, reason }: { host: string; reason: string }) =>
    `a request to ${host} is refused: ${reason}`,
});

export const PuniTestHostsRefused = defineException({
  tag: 'puni/user-platform-outbound/TestHostsRefused',
  message: ({ reason }: { reason: string }) => `test hosts are refused: ${reason}`,
});
