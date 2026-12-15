import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

const optionalText = 'string > 0 | undefined';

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
});

export type PuniTokenRequest = typeof tokenRequest.infer;

export interface PuniTokenResponseBody {
  readonly access_token: string;
  /** `DPoP` for a token bound to the key of the proof that came with the request (RFC 9449 5). */
  readonly token_type: 'Bearer' | 'DPoP';
  readonly expires_in: number;
  readonly refresh_token?: string | undefined;
  readonly scope: string;
}

export function readTokenRequest(received: unknown): PuniValueOrProblem<PuniTokenRequest> {
  const request = tokenRequest(received);
  return request instanceof type.errors ? { problem: request.summary } : { value: request };
}
