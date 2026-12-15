import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  type PuniNamedErrorBody,
  type PuniOidcConnectionRequest,
  type PuniSamlConnectionRequest,
  type PuniSamlProviderMetadata,
  readSamlProviderMetadata,
} from '@puni-monorepo/user-platform-contracts';
import { mayManageSso } from '@puni-monorepo/user-platform-domain';
import type {
  PuniCertificateFacts,
  PuniCertificateReader,
  PuniDomainClaimRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOidcRegistrar,
  PuniSamlRegistrar,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { readCertificates } from './certificates';
import { discoverOidcProvider, type PuniDiscoveryPorts } from './oidc-discovery';

export interface PuniSamlDescriptionPorts extends PuniDiscoveryPorts {
  readonly certificateReader: PuniCertificateReader;
}

export interface PuniSsoRegistrationPorts extends PuniSamlDescriptionPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'countOfPerson' | 'lock' | 'markDomainVerified' | 'remove'
  >;
}

interface PuniRegistration {
  /** New and random. */
  readonly id: string;
  readonly organization: string;
  readonly person: string;
  readonly session?: string | undefined;
  /** Ends the calls to the provider. */
  readonly signal: AbortSignal;
}

/** Writes, in the registration's transaction, what auth keeps beside the connection. */
interface PuniRegistrationRecord<Provider> {
  readonly recordRegistration?: ((provider: Provider) => Promise<void>) | undefined;
}

export type PuniSamlProvider = PuniSamlProviderMetadata & {
  readonly certificates: readonly PuniCertificateFacts[];
};

export type PuniOidcRegistration = PuniRegistration & PuniOidcConnectionRequest;
export type PuniSamlRegistration = PuniRegistration & PuniSamlConnectionRequest;

export type PuniRegistrationAnswer =
  | { readonly connection: { readonly id: string; readonly domainVerified: boolean } }
  | { readonly refusal: PuniNamedErrorBody };

/** How many connections one person may have registered, over all organizations. */
export const connectionsPerPerson = 10;

const tooMany: PuniRegistrationAnswer = {
  refusal: {
    error: 'sso-connection-limit',
    error_description: `one person registers at most ${String(connectionsPerPerson)} identity providers`,
  },
};

export const notPermitted = {
  refusal: {
    error: 'not-permitted',
    error_description: 'only an owner or admin of the organization manages its identity providers',
  },
} as const;

export const refuseProvider = (problem: string) => ({
  refusal: { error: 'sso-provider-refused', error_description: problem },
});

/**
 * Registers what `describeProvider` finds. The provider is asked, and the connection written, before
 * the transaction begins: the registrar reads past a transaction. Until the transaction commits the
 * connection signs nobody in, and does so then only if the organization holds its domain, verified.
 * Where the person lost the role meanwhile, or registered more than they may at once, it is removed
 * again.
 */
async function registerConnection<Provider>(
  ports: PuniSsoRegistrationPorts,
  { id, organization, person, domain }: Omit<PuniRegistration, 'signal'> & { domain: string },
  describeProvider: () => Promise<PuniValueOrProblem<Provider>>,
  register: (provider: Provider) => Promise<void>,
  { recordRegistration }: PuniRegistrationRecord<Provider>,
): Promise<PuniRegistrationAnswer> {
  const { domainClaims, locks, memberships, ssoConnections } = ports;
  const isPermitted = async () =>
    mayManageSso((await memberships.byKey({ organization, person }))?.role);
  const lateRefusal = async () => {
    if (!(await isPermitted())) return notPermitted;
    const count = await ssoConnections.countOfPerson(person);
    return count > connectionsPerPerson ? tooMany : undefined;
  };
  if (!(await isPermitted())) return notPermitted;
  const { value: provider, problem } = await describeProvider();
  if (problem !== undefined) return refuseProvider(problem);
  await register(provider);
  return ports.transactionRunner.run(async () => {
    await ssoConnections.lock(id);
    await locks.lock(`organization:${organization}`);
    await locks.lock(`domain:${domain}`);
    await locks.lock(`person:${person}`);
    const refusal = await lateRefusal();
    if (refusal !== undefined) {
      await ssoConnections.remove(id);
      return refusal;
    }
    const claim = await domainClaims.verifiedClaimOf(domain);
    const domainVerified = claim?.organization === organization;
    if (domainVerified) await ssoConnections.markDomainVerified(id);
    await recordRegistration?.(provider);
    return { connection: { id, domainVerified } };
  });
}

/**
 * Registers, as the person who asks, the OIDC provider that a discovery URL describes; `record`
 * writes in the registration's transaction.
 */
export function registerOidcConnection(
  ports: PuniSsoRegistrationPorts & { readonly oidcRegistrar: PuniOidcRegistrar },
  { id, organization, person, signal, ...request }: PuniOidcRegistration,
  record: PuniRegistrationRecord<unknown> = {},
): Promise<PuniRegistrationAnswer> {
  const { clientId, clientSecret, discoveryUrl, domain } = request;
  return registerConnection(
    ports,
    { id, organization, person, domain },
    () => discoverOidcProvider(ports, { discoveryUrl, signal }),
    (provider) =>
      ports.oidcRegistrar.register({
        ...provider,
        id,
        organization,
        domain,
        discoveryUrl,
        clientId,
        clientSecret,
      }),
    record,
  );
}

function isSecure(url: string, { testHosts }: PuniDiscoveryPorts): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' || (protocol === 'http:' && testHosts?.has(hostname) === true);
}

async function fetchMetadata(
  ports: PuniDiscoveryPorts,
  metadataUrl: string,
  signal: AbortSignal,
): Promise<PuniValueOrProblem<string>> {
  if (!isSecure(metadataUrl, ports)) return { problem: 'the metadata URL must be an https URL' };
  const url = new URL(metadataUrl);
  try {
    const response = await ports.outboundFetch.fetch(url, { redirect: 'error', signal });
    if (response.ok) return { value: await response.text() };
    await response.body?.cancel();
    return { problem: `the metadata URL answered ${String(response.status)}` };
  } catch (cause) {
    ports.logFailure(`the SAML metadata at ${url.host} cannot be read`, cause);
    return { problem: 'the SAML metadata cannot be read' };
  }
}

/** The browser goes to the sign-in URL, so one of another scheme would be a script of auth's site. */
export async function describeSamlProvider(
  ports: PuniSamlDescriptionPorts,
  request: { readonly metadataUrl: string } | { readonly metadataXml: string },
  signal: AbortSignal,
): Promise<PuniValueOrProblem<PuniSamlProvider>> {
  const metadata =
    'metadataUrl' in request
      ? await fetchMetadata(ports, request.metadataUrl, signal)
      : { value: request.metadataXml };
  if (metadata.value === undefined) return metadata;
  const { value: provider, problem } = readSamlProviderMetadata(metadata.value);
  if (provider === undefined) return { problem };
  if (!isSecure(provider.signInUrl, ports)) {
    return { problem: "the metadata's sign-in URL must be an https URL" };
  }
  const certificates = readCertificates(ports, provider.signingCertificates);
  if (certificates.value === undefined) return { problem: certificates.problem };
  return { value: { ...provider, certificates: certificates.value } };
}

/**
 * Registers, as the person who asks, the SAML provider that its metadata describes, refusing a
 * signing certificate it cannot read; `record` writes in the registration's transaction.
 */
export function registerSamlConnection(
  ports: PuniSsoRegistrationPorts & { readonly samlRegistrar: PuniSamlRegistrar },
  { id, organization, person, signal, ...request }: PuniSamlRegistration,
  record: PuniRegistrationRecord<PuniSamlProvider> = {},
): Promise<PuniRegistrationAnswer> {
  const { domain } = request;
  return registerConnection(
    ports,
    { id, organization, person, domain },
    () => describeSamlProvider(ports, request, signal),
    ({ entityId, signInUrl, signingCertificates }) =>
      ports.samlRegistrar.register({
        entityId,
        signInUrl,
        signingCertificates,
        id,
        organization,
        domain,
      }),
    record,
  );
}
