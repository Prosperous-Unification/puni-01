import { defineException } from 'application-exception';

export const PuniEmailHeaderBroken = defineException({
  tag: 'puni/user-platform-email/EmailHeaderBroken',
  message: ({ header }: { header: string }) =>
    `a message was not sent: its ${header} holds a line break, which would start a header of its own`,
});
