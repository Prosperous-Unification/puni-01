import { errorNameOf } from '@puni-monorepo/shared-failures';
import { describeRefusal } from './ask-auth';
import { signInClient } from './sign-in-client';

/**
 * Signs in with a passkey the browser holds and goes to `returnAddress`; what went wrong otherwise.
 * better-auth's client is not given the passkey plugin, so the page asks WebAuthn itself.
 */
export async function signInWithPasskey(returnAddress: string): Promise<string | undefined> {
  const asked = await signInClient.$fetch<PublicKeyCredentialRequestOptionsJSON>(
    '/passkey/generate-authenticate-options',
    { method: 'GET' },
  );
  if (asked.error !== null) return describeRefusal(asked.error);
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(asked.data);
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({ publicKey });
  } catch (cause) {
    if (errorNameOf(cause) === 'NotAllowedError') return 'No passkey was used.';
    throw cause;
  }
  if (!(credential instanceof PublicKeyCredential)) return 'No passkey was used.';
  const verified = await signInClient.$fetch<{ readonly redirect?: boolean }>(
    '/passkey/verify-authentication',
    { method: 'POST', body: { response: credential.toJSON() } },
  );
  if (verified.error !== null) return describeRefusal(verified.error);
  // Auth sends the browser on itself where it goes on with an authorization.
  if (verified.data.redirect !== true) window.location.assign(returnAddress);
  return undefined;
}
