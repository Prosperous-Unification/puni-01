import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniTransactionRunner } from '@puni-monorepo/user-platform-ports';
import {
  endedSignInRefusal,
  type PuniEndedSignInPorts,
  type PuniRequestOfPerson,
} from './ended-sign-ins';
import { PuniPasskeyRegistrationUndone } from './failures';

export interface PuniPasskeyRegistrationPorts extends PuniEndedSignInPorts {
  readonly transactionRunner: PuniTransactionRunner;
}

/** What the passkey plugin answered; a refusal undoes all it wrote. */
export interface PuniPluginAnswer<Answer> {
  readonly outcome: 'registered' | 'refused';
  readonly answer: Answer;
}

/**
 * Adds a passkey by the plugin's `verifyRegistration`, in this transaction. The plugin has no hook
 * on the passkey it writes, and a later-removed one may already have signed in, so the person's
 * lock is taken and the counter compared first: if sign-ins ended since the request read its
 * number, it is refused by name, the endpoint uncalled; a cleanup awaiting the lock removes it.
 */
export async function registerPasskey<Answer>(
  ports: PuniPasskeyRegistrationPorts,
  request: PuniRequestOfPerson,
  verifyRegistration: () => Promise<PuniPluginAnswer<Answer>>,
): Promise<{ readonly answer: Answer } | { readonly refusal: PuniNamedErrorBody }> {
  let refused: { readonly answer: Answer } | undefined;
  try {
    return await ports.transactionRunner.run(async () => {
      const refusal = await endedSignInRefusal(ports, request);
      if (refusal !== undefined) return { refusal };
      const { outcome, answer } = await verifyRegistration();
      if (outcome === 'registered') return { answer };
      refused = { answer };
      throw new PuniPasskeyRegistrationUndone({ details: {} });
    });
  } catch (cause) {
    if (refused === undefined || !(cause instanceof PuniPasskeyRegistrationUndone)) throw cause;
    return refused;
  }
}
