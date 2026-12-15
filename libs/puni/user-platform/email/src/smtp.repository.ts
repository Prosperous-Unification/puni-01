import { createTransport } from 'nodemailer';
import type { PuniEmailSender } from '@puni-monorepo/user-platform-ports';
import { PuniEmailHeaderBroken } from './failures';

const lineBreak = /[\r\n]/u;

/** Sends mail through the SMTP server of `url` (smtp: or smtps:, with its login), from `from`. */
export function createSmtpSender({
  url,
  from,
}: {
  readonly url: string;
  readonly from: string;
}): PuniEmailSender {
  const transport = createTransport(url);
  return {
    async send({ to, subject, text }) {
      if (lineBreak.test(subject)) {
        throw new PuniEmailHeaderBroken({ details: { header: 'Subject' } });
      }
      await transport.sendMail({ from, to, subject, text });
    },
  };
}
