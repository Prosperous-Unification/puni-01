import type { PuniEmailSender } from '@puni-monorepo/user-platform-ports';

/** The mail better-auth asks auth to send, to an address better-auth read from the user row. */
export interface PuniAccountMail {
  readonly sendVerification: (to: string, token: string) => Promise<void>;
  readonly sendReset: (to: string, token: string) => Promise<void>;
}

/**
 * Links to the pages at `url` that send the token back to auth's own routes, which share their
 * paths, since better-auth's routes of those names are disabled.
 */
export function accountMailOf(url: string, emailSender: () => PuniEmailSender): PuniAccountMail {
  const linkTo = (path: string, token: string) =>
    `${url}${path}?${new URLSearchParams({ token }).toString()}`;
  return {
    sendVerification: (to, token) =>
      emailSender().send({
        to,
        subject: 'Verify your email address',
        text: `To verify the email address of your account, open this link and enter the account's password where it asks:\n\n${linkTo('/verify-email', token)}\n\nIf you did not sign up, you need do nothing.`,
      }),
    sendReset: (to, token) =>
      emailSender().send({
        to,
        subject: 'Reset your password',
        text: `To choose a new password, open this link. Every session of the account ends.\n\n${linkTo('/reset-password', token)}\n\nIf you did not ask for this, you need do nothing.`,
      }),
  };
}
