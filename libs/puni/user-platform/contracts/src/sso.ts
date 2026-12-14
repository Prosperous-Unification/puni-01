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

/** As much as auth reads of an answer from outside. */
const metadataLimit = 1_048_576;

/** What an admin gives to register a SAML provider: where its metadata is, or the metadata. */
const samlConnectionRequests = {
  metadataUrl: type({ '+': 'delete', metadataUrl: 'string.url', domain: domainName }),
  metadataXml: type({
    '+': 'delete',
    metadataXml: type('string > 0').atMostLength(metadataLimit),
    domain: domainName,
  }),
};

export type PuniSamlConnectionRequest =
  typeof samlConnectionRequests.metadataUrl.infer | typeof samlConnectionRequests.metadataXml.infer;

/** Never with the client secret. Each protocol's own part is what to register with the provider. */
export type PuniSsoConnectionBody = {
  readonly id: string;
  readonly domain: string;
  /** Nobody signs in through the connection while it is false. */
  readonly domainVerified: boolean;
} & (
  | { readonly redirectUri: string }
  | {
      /** Auth's own, where its metadata is too. */
      readonly entityId: string;
      /** The assertion consumer service, which takes the provider's posts. */
      readonly acsUrl: string;
    }
);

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

function has(received: unknown, name: string): boolean {
  return typeof received === 'object' && received !== null && name in received;
}

/** Judged as SAML where it names metadata in either way, else as OIDC. */
export function readSsoConnectionRequest(
  received: unknown,
): PuniValueOrProblem<PuniOidcConnectionRequest | PuniSamlConnectionRequest> {
  const { metadataUrl, metadataXml } = samlConnectionRequests;
  const isByUrl = has(received, 'metadataUrl');
  const isByXml = has(received, 'metadataXml');
  if (isByUrl && isByXml) return { problem: 'give metadataUrl or metadataXml, not both' };
  const readRequest = isByUrl ? metadataUrl : isByXml ? metadataXml : oidcConnectionRequest;
  const request = readRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readSsoLinkRequest(received: unknown): PuniValueOrProblem<PuniSsoLinkRequest> {
  const request = linkRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
