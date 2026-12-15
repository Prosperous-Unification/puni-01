import { Elysia } from 'elysia';
import {
  type PuniEmailVerificationRequest,
  type PuniNamedErrorBody,
  type PuniPasswordResetRequest,
  readEmailVerificationRequest,
  readPasswordResetRequest,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { readJson, refuse } from './signed-in';

type PuniAnswerOrRefusal =
  { readonly status: true } | { readonly refusal: PuniNamedErrorBody; readonly status: number };

export interface PuniAccountRequests {
  readonly isTrusted: (address: string) => Promise<boolean>;
  /** Verifies the address the mailed token names, for the account's password. */
  readonly verifyAddress: (request: PuniEmailVerificationRequest) => Promise<PuniAnswerOrRefusal>;
  readonly resetPassword: (request: PuniPasswordResetRequest) => Promise<PuniAnswerOrRefusal>;
}

const untrustedOrigin: PuniNamedErrorBody = {
  error: 'untrusted-origin',
  error_description: "the request's origin is none of auth's own",
};

/** Read from a request of one of auth's own origins, or why not. */
async function readFromOwnOrigin<Body>(
  request: Request,
  isTrusted: (address: string) => Promise<boolean>,
  readRequest: (received: unknown) => PuniValueOrProblem<Body>,
): Promise<{ readonly value: Body } | { readonly refused: Response }> {
  const origin = request.headers.get('origin');
  if (origin === null || !(await isTrusted(origin))) return { refused: refuse(untrustedOrigin) };
  const read = readRequest(await readJson(request));
  if (read.problem === undefined) return { value: read.value };
  return { refused: refuse({ error: 'invalid-request', error_description: read.problem }) };
}

const answer = (answered: PuniAnswerOrRefusal): Response =>
  'refusal' in answered ? refuse(answered.refusal, answered.status) : Response.json(answered);

/**
 * Auth's own routes that take a mailed token back, in place of better-auth's, which are disabled
 * because each proves an address and so ends the ways in made before the proof.
 */
export function createAccountRoutes(accounts: PuniAccountRequests) {
  return new Elysia()
    .post(
      '/verify-email',
      async ({ request }) => {
        const read = await readFromOwnOrigin(
          request,
          accounts.isTrusted,
          readEmailVerificationRequest,
        );
        if ('refused' in read) return read.refused;
        return answer(await accounts.verifyAddress(read.value));
      },
      { parse: 'none' },
    )
    .post(
      '/reset-password',
      async ({ request }) => {
        const read = await readFromOwnOrigin(request, accounts.isTrusted, readPasswordResetRequest);
        if ('refused' in read) return read.refused;
        return answer(await accounts.resetPassword(read.value));
      },
      { parse: 'none' },
    );
}
