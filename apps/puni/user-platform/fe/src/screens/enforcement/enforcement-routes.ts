import { errorNameOf } from '@puni-monorepo/shared-failures';
import type { PuniRecoveryBody, PuniRolloutBody } from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { askOwnRoute, type PuniOwnRouteAnswer } from '../reauthentication/ask-own-route';
import { describeRefusal } from '../sign-in/ask-auth';

const ofOrganization = (organization: string, rest: string) =>
  `/organizations/${encodeURIComponent(organization)}${rest}`;

export const turnOnEnforcement = (organization: string) =>
  askOwnRoute<PuniRolloutBody>('POST', ofOrganization(organization, '/enforcement'));

export const turnOffEnforcement = (organization: string) =>
  askOwnRoute<PuniRolloutBody>('DELETE', ofOrganization(organization, '/enforcement'));

export const confirmRecovery = (organization: string, token: string) =>
  askOwnRoute<PuniRecoveryBody>('POST', ofOrganization(organization, '/recovery/confirmation'), {
    body: { token },
  });

const noPasskeyUsed = { refusal: 'No passkey was used.' } as const;

/** What the browser's authenticator answered, or nothing where the person let it answer nothing. */
async function askAuthenticator(ask: () => Promise<Credential | null>) {
  try {
    const credential = await ask();
    return credential instanceof PublicKeyCredential ? credential : undefined;
  } catch (cause) {
    if (errorNameOf(cause) === 'NotAllowedError') return undefined;
    throw cause;
  }
}

/**
 * Makes a passkey in the browser and adds it by auth's route; the plugin's own route, which
 * better-auth's passkey client posts to, is disabled.
 */
export async function enrolPasskey(name: string): Promise<PuniOwnRouteAnswer<unknown>> {
  const asked = await authClient.$fetch<PublicKeyCredentialCreationOptionsJSON>(
    '/passkey/generate-register-options',
    { method: 'GET' },
  );
  if (asked.error !== null) return { refusal: describeRefusal(asked.error) };
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(asked.data);
  const credential = await askAuthenticator(() => navigator.credentials.create({ publicKey }));
  if (credential === undefined) return noPasskeyUsed;
  return askOwnRoute('POST', '/passkeys', { body: { response: credential.toJSON(), name } });
}

/** Signs the owner in by their passkey for a recovery, which auth confirms by a mailed link. */
export async function startRecovery(
  organization: string,
): Promise<PuniOwnRouteAnswer<{ readonly confirmation: string }>> {
  const asked = await authClient.$fetch<PublicKeyCredentialRequestOptionsJSON>(
    '/passkey/generate-authenticate-options',
    { method: 'GET' },
  );
  if (asked.error !== null) return { refusal: describeRefusal(asked.error) };
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(asked.data);
  const credential = await askAuthenticator(() => navigator.credentials.get({ publicKey }));
  if (credential === undefined) return noPasskeyUsed;
  return askOwnRoute('POST', ofOrganization(organization, '/recovery'), {
    body: { response: credential.toJSON() },
  });
}
