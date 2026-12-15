import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { delegationAskedOf, delegationFields, type PuniDelegationAsked } from './delegation-asked';

const optionalText = 'string > 0 | undefined';

/** RFC 8693 3: the only subject a token exchange of auth takes, one of auth's access tokens. */
export const accessTokenType = 'urn:ietf:params:oauth:token-type:access_token';

/** The parameters of RFC 6749 auth's grants read; the client's own are oauth-provider's to read. */
const tokenRequest = type({
  '+': 'delete',
  grant_type: 'string > 0',
  'code?': optionalText,
  'device_code?': optionalText,
  'code_verifier?': optionalText,
  'redirect_uri?': optionalText,
  'refresh_token?': optionalText,
  'resource?': optionalText,
  'scope?': optionalText,
  'subject_token?': optionalText,
  'subject_token_type?': optionalText,
  /** A DPoP proof by the key the subject token is bound to, with `ath` its hash. */
  'subject_token_proof?': optionalText,
  ...delegationFields,
});

export type PuniTokenRequest = typeof tokenRequest.infer;

export interface PuniTokenResponseBody {
  readonly access_token: string;
  /** `DPoP` for a token bound to the key of the proof that came with the request (RFC 9449 5). */
  readonly token_type: 'Bearer' | 'DPoP';
  readonly expires_in: number;
  readonly refresh_token?: string | undefined;
  readonly scope: string;
  /** RFC 8693 2.2.1, on an exchange's answer. */
  readonly issued_token_type?: typeof accessTokenType | undefined;
}

export function readTokenRequest(received: unknown): PuniValueOrProblem<PuniTokenRequest> {
  const request = tokenRequest(received);
  return request instanceof type.errors ? { problem: request.summary } : { value: request };
}

interface PuniTokenExchange extends PuniDelegationAsked {
  readonly subjectToken: string;
  readonly subjectTokenProof: string;
}

/** What an exchange asks for its child delegation, or what it lacks. */
export function readTokenExchange(
  request: PuniTokenRequest,
): PuniValueOrProblem<PuniTokenExchange> {
  const { subject_token: subjectToken, subject_token_proof: subjectTokenProof } = request;
  if (subjectToken === undefined) return { problem: 'subject_token is required' };
  if (request.subject_token_type !== accessTokenType) {
    return { problem: `subject_token_type must be ${accessTokenType}` };
  }
  if (subjectTokenProof === undefined) {
    return { problem: "subject_token_proof is required: a DPoP proof by the subject token's key" };
  }
  const asked = delegationAskedOf(request);
  if (asked.value === undefined) return asked;
  return { value: { subjectToken, subjectTokenProof, ...asked.value } };
}
