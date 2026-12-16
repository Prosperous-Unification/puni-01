import { Elysia } from 'elysia';
import {
  type PuniNamedErrorBody,
  type PuniPasskeyRegistrationRequest,
  readPasskeyRegistrationRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

/** Signed in, as found by a request that read the sign-in counter before its session. */
interface PuniCountedSignIn extends PuniSignedIn {
  readonly signInNumber: number;
}

export interface PuniPasskeyRequests {
  readonly readSession: (headers: Headers) => Promise<PuniCountedSignIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  /** The passkey the plugin wrote and the cookies of its answer, or a refusal and its status. */
  readonly registerPasskey: (
    signedIn: PuniCountedSignIn,
    request: PuniPasskeyRegistrationRequest,
  ) => Promise<
    | { readonly passkey: unknown; readonly cookies: readonly string[] }
    | { readonly refusal: PuniNamedErrorBody; readonly status?: number }
  >;
  readonly deletePasskey: (
    signedIn: PuniSignedIn,
    passkey: string,
  ) => Promise<PuniOrRefusal<{ readonly deleted: string }>>;
}

/** Auth's own routes that add and delete a passkey, in place of the plugin's, which are disabled. */
export function createPasskeyRoutes(passkeys: PuniPasskeyRequests) {
  return new Elysia()
    .delete(
      '/passkeys/:passkey',
      async ({ request, params: { passkey } }) => {
        const reading = await readSignedIn(request, passkeys);
        if ('refusal' in reading) return refuse(reading.refusal);
        const answer = await passkeys.deletePasskey(reading.signedIn, passkey);
        return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer);
      },
      { parse: 'none' },
    )
    .post(
      '/passkeys',
      async ({ request }) => {
        const reading = await readSignedIn(request, passkeys);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readPasskeyRegistrationRequest(await readJson(request));
        if (value === undefined) {
          return refuse({ error: 'invalid-request', error_description: problem });
        }
        const answer = await passkeys.registerPasskey(reading.signedIn, value);
        if ('refusal' in answer) return refuse(answer.refusal, answer.status);
        const response = Response.json(answer.passkey);
        for (const cookie of answer.cookies) response.headers.append('set-cookie', cookie);
        return response;
      },
      { parse: 'none' },
    );
}
