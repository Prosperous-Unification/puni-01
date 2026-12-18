import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

export const domainName = type('string')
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

function has(received: unknown, name: string): boolean {
  return typeof received === 'object' && received !== null && name in received;
}

/** Its call would end sessions by a request bound to no browser, so it is refused, not dropped. */
function backChannelProblemOf(received: unknown): string | undefined {
  if (typeof received !== 'object' || received === null) return undefined;
  const named = Object.keys(received).find((name) => /back.?channel.?logout/iu.test(name));
  return named && `${named} is refused: auth takes no back-channel logout`;
}

/** Judged as SAML where it names metadata in either way, else as OIDC. */
export function readSsoConnectionRequest(
  received: unknown,
): PuniValueOrProblem<PuniOidcConnectionRequest | PuniSamlConnectionRequest> {
  const { metadataUrl, metadataXml } = samlConnectionRequests;
  const backChannel = backChannelProblemOf(received);
  if (backChannel !== undefined) return { problem: backChannel };
  const isByUrl = has(received, 'metadataUrl');
  const isByXml = has(received, 'metadataXml');
  if (isByUrl && isByXml) return { problem: 'give metadataUrl or metadataXml, not both' };
  const readRequest = isByUrl ? metadataUrl : isByXml ? metadataXml : oidcConnectionRequest;
  const request = readRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

const oidcConnectionUpdate = type({
  '+': 'delete',
  'discoveryUrl?': 'string.url',
  'clientId?': 'string > 0',
  'clientSecret?': 'string > 0',
  'domain?': domainName,
});

/** Of an OIDC connection; one with only `domain` changes a connection of either protocol. */
export type PuniOidcConnectionUpdate = typeof oidcConnectionUpdate.infer;

const samlConnectionUpdates = {
  metadataUrl: type({ '+': 'delete', metadataUrl: 'string.url', 'domain?': domainName }),
  metadataXml: type({
    '+': 'delete',
    metadataXml: type('string > 0').atMostLength(metadataLimit),
    'domain?': domainName,
  }),
};

/** New metadata, whose certificates take the place of those the connection has. */
export type PuniSamlConnectionUpdate =
  typeof samlConnectionUpdates.metadataUrl.infer | typeof samlConnectionUpdates.metadataXml.infer;

const oidcNames = ['discoveryUrl', 'clientId', 'clientSecret'] as const;

export function readSsoConnectionUpdate(
  received: unknown,
): PuniValueOrProblem<PuniOidcConnectionUpdate | PuniSamlConnectionUpdate> {
  const backChannel = backChannelProblemOf(received);
  if (backChannel !== undefined) return { problem: backChannel };
  const isByUrl = has(received, 'metadataUrl');
  const isByXml = has(received, 'metadataXml');
  if (isByUrl && isByXml) return { problem: 'give metadataUrl or metadataXml, not both' };
  const isOidc = oidcNames.some((name) => has(received, name));
  if (isOidc && (isByUrl || isByXml)) {
    return { problem: 'give the values of OIDC or of SAML, not both' };
  }
  const { metadataUrl, metadataXml } = samlConnectionUpdates;
  const readUpdate = isByUrl ? metadataUrl : isByXml ? metadataXml : oidcConnectionUpdate;
  const update = readUpdate(received);
  if (update instanceof type.errors) return { problem: problemOf(update) };
  if (Object.keys(update).length === 0) return { problem: 'give at least one value to change' };
  return { value: update };
}

const discoveryConnectionRequest = type({ '+': 'delete', connection: 'string > 0' });

export type PuniDiscoveryConnectionRequest = typeof discoveryConnectionRequest.infer;

export function readDiscoveryConnectionRequest(
  received: unknown,
): PuniValueOrProblem<PuniDiscoveryConnectionRequest> {
  const request = discoveryConnectionRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readSsoLinkRequest(received: unknown): PuniValueOrProblem<PuniSsoLinkRequest> {
  const request = linkRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
