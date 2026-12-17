import { defineException } from 'application-exception';

/** It names the host and no address or path: the first maps a private network, the second may hold a secret. */
export const PuniOutboundRefused = defineException({
  tag: 'puni/user-platform-outbound/OutboundRefused',
  message: ({ host, reason }: { host: string; reason: string }) =>
    `a request to ${host} is refused: ${reason}`,
});

export const PuniAnswerTooLong = defineException({
  tag: 'puni/user-platform-outbound/AnswerTooLong',
  message: ({ host, limitBytes }: { host: string; limitBytes: number }) =>
    `the answer of ${host} is cut off: it is more than ${String(limitBytes)} bytes, unpacked`,
});

export const PuniTestHostsRefused = defineException({
  tag: 'puni/user-platform-outbound/TestHostsRefused',
  message: ({ reason }: { reason: string }) => `test hosts are refused: ${reason}`,
});

/** Never names the token asked about. */
export const PuniAuthAnswerUnusable = defineException({
  tag: 'puni/user-platform-outbound/AuthAnswerUnusable',
  message: ({ endpoint, reason }: { endpoint: string; reason: string }) =>
    `auth's ${endpoint} answer is unusable: ${reason}`,
});
