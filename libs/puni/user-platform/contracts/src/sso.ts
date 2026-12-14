import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

const domainName = type('string')
  .pipe((name) => name.toLowerCase())
  .to(/^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{0,61}[a-z\d]$/)
  .describe('a domain name');

/** What an admin gives to register an OIDC provider; whatever else is sent is dropped. */
const oidcConnectionRequest = type({
  '+': 'delete',
  discoveryUrl: 'string.url',
  clientId: 'string > 0',
  clientSecret: 'string > 0',
  domain: domainName,
});

export type PuniOidcConnectionRequest = typeof oidcConnectionRequest.infer;

/** Never with the client secret. */
export interface PuniSsoConnectionBody {
  readonly id: string;
  readonly domain: string;
  /** Nobody signs in through the connection while it is false. */
  readonly domainVerified: boolean;
  /** The redirect URI to register with the provider. */
  readonly redirectUri: string;
}

const linkRequest = type({
  '+': 'delete',
  callbackUrl: 'string > 0',
  errorUrl: 'string > 0',
});

export type PuniSsoLinkRequest = typeof linkRequest.infer;

/** Without the values given, one of which may be a secret. */
function problemOf(errors: InstanceType<typeof type.errors>): string {
  return [...errors]
    .map(({ path, expected }) => `${path.join('.')} must be ${expected}`)
    .join('; ');
}

export function readOidcConnectionRequest(
  received: unknown,
): PuniValueOrProblem<PuniOidcConnectionRequest> {
  const request = oidcConnectionRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readSsoLinkRequest(received: unknown): PuniValueOrProblem<PuniSsoLinkRequest> {
  const request = linkRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
