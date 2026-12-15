import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

const optionalText = 'string > 0 | undefined';

/** The parameters of RFC 6749 auth's grants read; the client's own are oauth-provider's to read. */
const tokenRequest = type({
  '+': 'delete',
  grant_type: 'string > 0',
  'code?': optionalText,
  'code_verifier?': optionalText,
  'redirect_uri?': optionalText,
  'refresh_token?': optionalText,
  'resource?': optionalText,
  'scope?': optionalText,
});

export type PuniTokenRequest = typeof tokenRequest.infer;

export interface PuniTokenResponseBody {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly scope: string;
}

export function readTokenRequest(received: unknown): PuniValueOrProblem<PuniTokenRequest> {
  const request = tokenRequest(received);
  return request instanceof type.errors ? { problem: request.summary } : { value: request };
}
