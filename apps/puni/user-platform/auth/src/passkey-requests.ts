import { isAPIError } from 'better-auth/api';
import {
  type PuniNamedErrorBody,
  readNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  deletePasskey,
  passkeyEnrolmentRefusal,
  type PuniPasskeyDeletionPorts,
  type PuniPasskeyRegistrationPorts,
  type PuniPluginAnswer,
  registerPasskey,
} from '@puni-monorepo/user-platform-identity';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import { answerOwnRoute } from './sso-round-trip';
import type { PuniPasskeyRequests } from './transport/passkey-routes';

type PluginRefusal = { readonly refusal: PuniNamedErrorBody; readonly status: number };
type Registered = { readonly passkey: unknown; readonly cookies: readonly string[] };

/** In the shape of auth's refusals, where the plugin named its own by a code. */
export function pluginRefusalOf(body: unknown, message: string): PuniNamedErrorBody {
  const named = readNamedErrorBody(body);
  if (named.value !== undefined) return named.value;
  const code = typeof body === 'object' && body !== null && 'code' in body ? body.code : undefined;
  const error =
    typeof code === 'string' ? code.toLowerCase().replaceAll('_', '-') : 'passkey-refused';
  return { error, error_description: message || 'the passkey plugin refused it' };
}

/** The plugin's endpoint, whose refusal comes back as an answer and whose failure is rejected. */
async function verifyRegistration(
  auth: PuniAuth,
  headers: Headers,
  body: Parameters<PuniPasskeyRequests['registerPasskey']>[1],
): Promise<PuniPluginAnswer<Registered | PluginRefusal>> {
  try {
    const answer = await auth.api.verifyPasskeyRegistration({ headers, body, returnHeaders: true });
    const registered = { passkey: answer.response, cookies: answer.headers.getSetCookie() };
    return { outcome: 'registered', answer: registered };
  } catch (cause) {
    if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
    const refusal = pluginRefusalOf(cause.body, cause.message);
    return { outcome: 'refused', answer: { refusal, status: cause.statusCode } };
  }
}

/**
 * What auth's passkey routes ask: an addition answered by the plugin's endpoint inside auth's guard,
 * once enforcement admits the session, and a deletion by auth alone.
 */
export function passkeyRequestsOf(
  auth: PuniAuth,
  ports: PuniPasskeyRegistrationPorts &
    PuniPasskeyDeletionPorts &
    Parameters<typeof passkeyEnrolmentRefusal>[0] & {
      readonly readSignInNumber: () => Promise<number>;
    },
): PuniPasskeyRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      // Before the session, so that an end of sign-ins in between is found by the number.
      const signInNumber = await ports.readSignInNumber();
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers, signInNumber };
    },
    async registerPasskey({ person, session, headers, signInNumber }, body) {
      // Read before the registration's transaction, which takes person:<id> and no organization.
      const enforced = await passkeyEnrolmentRefusal(ports, { person, session });
      if (enforced !== undefined) return { refusal: enforced };
      const answer = await answerOwnRoute({ headers, signInNumber }, () =>
        registerPasskey(ports, { person, signInNumber }, () =>
          verifyRegistration(auth, headers, body),
        ),
      );
      return 'refusal' in answer ? answer : answer.answer;
    },
    deletePasskey: ({ person, session }, passkey) =>
      deletePasskey(ports, { person, session, passkey }),
  };
}
