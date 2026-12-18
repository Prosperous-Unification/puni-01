import { isAPIError } from 'better-auth/api';
import { errors, jwtVerify } from 'jose';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  type PuniLinkingGuardPorts,
  resetPassword,
  verifyAddress,
} from '@puni-monorepo/user-platform-identity';
import type { PuniPerson, PuniPersonRepository } from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import type { PuniAccountRequests } from './transport/account-routes';

type PuniAccountPorts = PuniLinkingGuardPorts &
  Pick<Parameters<typeof resetPassword>[0], 'domainClaims' | 'applyJoinPolicy'> & {
    readonly people: Pick<PuniPersonRepository, 'byId' | 'byEmail'>;
    readonly readSignInNumber: () => Promise<number>;
  };

const invalidToken = {
  refusal: { error: 'invalid-token', error_description: 'the link is wrong, spent or too old' },
  status: 400,
} as const;

/**
 * The person the token of a verification mail names, once its signature and age hold, so that an
 * address with an account and one without answer alike to anybody without a mailed token.
 */
async function personOfToken(
  auth: PuniAuth,
  { people }: PuniAccountPorts,
  token: string,
): Promise<PuniPerson | undefined> {
  const { secret } = await auth.$context;
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
    }));
  } catch (cause) {
    if (cause instanceof errors.JOSEError) return undefined;
    throw cause;
  }
  const { email, userId } = payload;
  if (typeof email !== 'string') return undefined;
  const person = await people.byEmail(email.toLowerCase());
  return userId === undefined || userId === person?.id ? person : undefined;
}

// Hashes as long where the person has no password, or there is no person, so the answer takes the
// same time.
export async function isPasswordOf(
  auth: PuniAuth,
  person: string | undefined,
  password: string,
): Promise<boolean> {
  const { internalAdapter, password: hashing } = await auth.$context;
  const hash =
    person === undefined
      ? undefined
      : (await internalAdapter.findCredentialAccount(person))?.password;
  if (typeof hash !== 'string') {
    await hashing.hash(password);
    return false;
  }
  return hashing.verify({ hash, password });
}

// A sign-up makes no session, so no session proves the browser signed up: the password does.
async function passwordRefusal(
  auth: PuniAuth,
  person: string,
  password: string | undefined,
): Promise<PuniNamedErrorBody | undefined> {
  if (password === undefined) {
    return {
      error: 'password-required',
      error_description: "enter the account's password to verify its address",
    };
  }
  if (await isPasswordOf(auth, person, password)) return undefined;
  return { error: 'invalid-password', error_description: 'the password is wrong' };
}

type PuniEndpointRefusal = { readonly refusal: PuniNamedErrorBody; readonly status: number };

/** What `call` of better-auth's endpoint resolves to, or its refusal by code; a failure is rejected. */
async function callEndpoint<Answer>(
  call: () => Promise<Answer>,
): Promise<{ readonly value: Answer } | PuniEndpointRefusal> {
  try {
    return { value: await call() };
  } catch (cause) {
    if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
    const code = typeof cause.body?.code === 'string' ? cause.body.code : 'refused';
    if (code === 'INVALID_TOKEN' || code === 'TOKEN_EXPIRED') return invalidToken;
    const error = code.toLowerCase().replaceAll('_', '-');
    return { refusal: { error, error_description: cause.message }, status: 400 };
  }
}

/** What auth's account routes ask, answered by better-auth's endpoints inside auth's guards. */
export function accountRequestsOf(auth: PuniAuth, ports: PuniAccountPorts): PuniAccountRequests {
  return {
    isTrusted: async (address) => (await auth.$context).isTrustedOrigin(address),
    async verifyAddress({ token, password }) {
      // Before the proof, so that an end of sign-ins in between is found by the number.
      const signInNumber = await ports.readSignInNumber();
      const person = await personOfToken(auth, ports, token);
      if (person === undefined) return invalidToken;
      const refusal = await passwordRefusal(auth, person.id, password);
      if (refusal !== undefined) return { refusal, status: 403 };
      const called = await callEndpoint(() =>
        verifyAddress(ports, { person: person.id, signInNumber }, () =>
          auth.api.verifyEmail({ query: { token } }),
        ),
      );
      if ('refusal' in called) return called;
      if ('refusal' in called.value) return { refusal: called.value.refusal, status: 403 };
      return { status: true };
    },
    async resetPassword({ token, newPassword }) {
      const { internalAdapter } = await auth.$context;
      // The endpoint checks the token again, and its age, in the transaction.
      const found = await internalAdapter.findVerificationValue(`reset-password:${token}`);
      if (found === null) return invalidToken;
      const called = await callEndpoint(() =>
        resetPassword(ports, { person: found.value }, () =>
          auth.api.resetPassword({ body: { token, newPassword } }),
        ),
      );
      return 'refusal' in called ? called : { status: true };
    },
  };
}
