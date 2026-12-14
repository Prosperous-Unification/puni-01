import type {
  PuniNamedErrorBody,
  PuniOidcConnectionRequest,
} from '@puni-monorepo/user-platform-contracts';
import { mayManageSso } from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOidcRegistrar,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { discoverOidcProvider, type PuniDiscoveryPorts } from './oidc-discovery';

export interface PuniSsoRegistrationPorts extends PuniDiscoveryPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'lock' | 'markDomainVerified' | 'remove'
  >;
  /** Registers as the person who asks. */
  readonly oidcRegistrar: PuniOidcRegistrar;
}

export interface PuniOidcRegistration extends PuniOidcConnectionRequest {
  /** New and random. */
  readonly id: string;
  readonly organization: string;
  readonly person: string;
  /** Ends the calls to the provider. */
  readonly signal: AbortSignal;
}

type PuniRegistrationAnswer =
  | { readonly connection: { readonly id: string; readonly domainVerified: boolean } }
  | { readonly refusal: PuniNamedErrorBody };

const notPermitted: PuniRegistrationAnswer = {
  refusal: {
    error: 'not-permitted',
    error_description: 'only an owner or admin of the organization registers its identity provider',
  },
};

/**
 * Registers the OIDC provider that a discovery URL describes. The provider is asked, and the
 * connection written, before the transaction begins: the registrar reads past a transaction. Until
 * the transaction commits the connection signs nobody in, and does so then only if the organization
 * holds its domain, verified. Where the person lost the role meanwhile, it is removed again.
 */
export async function registerOidcConnection(
  ports: PuniSsoRegistrationPorts,
  { id, organization, person, signal, ...request }: PuniOidcRegistration,
): Promise<PuniRegistrationAnswer> {
  const { domainClaims, locks, memberships, oidcRegistrar, ssoConnections } = ports;
  const { clientId, clientSecret, discoveryUrl, domain } = request;
  const isPermitted = async () =>
    mayManageSso((await memberships.byKey({ organization, person }))?.role);
  if (!(await isPermitted())) return notPermitted;
  const { value: provider, problem } = await discoverOidcProvider(ports, { discoveryUrl, signal });
  if (provider === undefined) {
    return { refusal: { error: 'sso-provider-refused', error_description: problem } };
  }
  await oidcRegistrar.register({
    ...provider,
    id,
    organization,
    domain,
    discoveryUrl,
    clientId,
    clientSecret,
  });
  return ports.transactionRunner.run(async () => {
    await ssoConnections.lock(id);
    await locks.lock(`organization:${organization}`);
    await locks.lock(`domain:${domain}`);
    if (!(await isPermitted())) {
      await ssoConnections.remove(id);
      return notPermitted;
    }
    const claim = await domainClaims.verifiedClaimOf(domain);
    const domainVerified = claim?.organization === organization;
    if (domainVerified) await ssoConnections.markDomainVerified(id);
    return { connection: { id, domainVerified } };
  });
}
