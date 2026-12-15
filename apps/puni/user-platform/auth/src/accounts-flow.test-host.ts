import { randomBytes } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import type { PuniTestBrowser, openTestAuth } from './auth.test-host';
import { createGate } from './linking-flow.test-host';

type Auth = Awaited<ReturnType<typeof openTestAuth>>;

export const newPassword = () => randomBytes(16).toString('hex');

/** Verification and reset by the mailed links, and what holds a request of either under way. */
export function openAccountsFlow(auth: Auth) {
  const signInWith = async (email: string, password: string) => {
    const browser = auth.openBrowser();
    const answer = await browser.send('POST', '/sign-in/email', { email, password });
    return { browser, isSignedIn: answer.ok };
  };
  return {
    /** Asks for a reset of `email`, as anybody may, and returns the token mailed to the account. */
    requestReset: async (email: string, asked = email): Promise<string> => {
      const answer = await auth.openBrowser().send('POST', '/request-password-reset', {
        email: asked,
      });
      if (!answer.ok) throw new Error(`the reset was not asked: ${await answer.text()}`);
      return (await auth.readMail(email)).token;
    },
    /** Sends the mailed token back with the password it sets, as the reset page does. */
    reset: (token: string, password: string, browser = auth.openBrowser()) =>
      browser.ask('POST', '/reset-password', { token, newPassword: password }),
    /** Sends the mailed token back, with the account's password where it is given. */
    verify: (browser: PuniTestBrowser, token: string, password?: string) =>
      browser.ask('POST', '/verify-email', { token, ...(password !== undefined && { password }) }),
    signInWith,
    isPasswordOf: async (email: string, password: string) =>
      (await signInWith(email, password)).isSignedIn,
    /** Holds the next end of sign-ins once it has raised the counter, which it then holds. */
    holdAfterRaise: () => {
      const gate = createGate();
      const { signInCounter } = auth;
      const raise = signInCounter.raise.bind(signInCounter);
      const spy = spyOn(signInCounter, 'raise').mockImplementationOnce(async () => {
        const raised = await raise();
        await gate.pass();
        return raised;
      });
      onTestFinished(() => {
        spy.mockRestore();
      });
      return gate;
    },
    /** Holds the next check of a password against its hash, once it has read the hash. */
    holdPasswordCheck: async () => {
      const gate = createGate();
      const { password } = await auth.auth.$context;
      const verify = password.verify.bind(password);
      const spy = spyOn(password, 'verify').mockImplementationOnce(async (checked) => {
        await gate.pass();
        return verify(checked);
      });
      onTestFinished(() => {
        spy.mockRestore();
      });
      return gate;
    },
  };
}
