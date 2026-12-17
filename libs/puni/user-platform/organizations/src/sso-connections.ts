import type {
  PuniNamedErrorBody,
  PuniOidcConnectionRequest,
  PuniOidcConnectionUpdate,
  PuniSamlConnectionRequest,
  PuniSamlConnectionUpdate,
} from '@puni-monorepo/user-platform-contracts';
import {
  isIdentityChange,
  isLastEnforcingConnection,
  mayManageSso,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniCertificateFacts,
  PuniDomainClaimRepository,
  PuniIdpCertificateRepository,
  PuniLinkedIdentityRepository,
  PuniOidcRegistrar,
  PuniRolloutRepository,
  PuniSamlRegistrar,
  PuniSsoConnectionChange,
  PuniSsoConnectionChanger,
  PuniSsoConnectionRepository,
  PuniSsoConnectionSettings,
} from '@puni-monorepo/user-platform-ports';
import { type PuniActivityLogPorts, recordActivity } from './activity-log';
import { type PuniConnectionLinkPorts, queueLinkedStatesOfConnection } from './events';
import { PuniSsoChangeRefused } from './failures';
import { discoverOidcProvider } from './oidc-discovery';
import {
  describeSamlProvider,
  notPermitted,
  type PuniRegistrationAnswer,
  type PuniSsoRegistrationPorts,
  refuseProvider,
  registerOidcConnection,
  registerSamlConnection,
} from './sso-registration';

export interface PuniSsoManagementPorts
  extends PuniSsoRegistrationPorts, PuniActivityLogPorts, PuniConnectionLinkPorts {
  readonly rollouts: PuniRolloutRepository;
  readonly idpCertificates: Pick<
    PuniIdpCertificateRepository,
    'replaceOfConnection' | 'removeOfConnection'
  >;
  readonly linkedIdentities: Pick<
    PuniLinkedIdentityRepository,
    'peopleOfConnection' | 'unlinkConnection'
  >;
  readonly domainClaims: Pick<
    PuniDomainClaimRepository,
    'byKey' | 'verifiedClaimOf' | 'nameDiscoveryConnection' | 'forgetDiscoveryConnection'
  >;
  readonly ssoConnections: Pick<
    PuniSsoConnectionRepository,
    'countOfPerson' | 'idsOfOrganization' | 'lock' | 'markDomainVerified' | 'remove' | 'settingsOf'
  >;
  /** Why, under enforced SSO, the session may not change the connections; read under organization:<id>. */
  readonly enforcedSettingsRefusal: (asked: {
    readonly session: string | undefined;
    readonly organization: string;
  }) => Promise<PuniNamedErrorBody | undefined>;
}

type PuniRegistrars = {
  readonly oidcRegistrar: PuniOidcRegistrar;
  readonly samlRegistrar: PuniSamlRegistrar;
};

interface PuniActor {
  readonly organization: string;
  readonly person: string;
  readonly session?: string | undefined;
}

export type PuniSsoRegistration = PuniActor & {
  readonly id: string;
  readonly signal: AbortSignal;
} & (PuniOidcConnectionRequest | PuniSamlConnectionRequest);

export type PuniSsoUpdate = PuniActor & {
  readonly connection: string;
  readonly signal: AbortSignal;
} & (PuniOidcConnectionUpdate | PuniSamlConnectionUpdate);

export type PuniSsoDeletion = PuniActor & { readonly connection: string };

export type PuniDiscoveryNaming = PuniActor & {
  readonly connection: string;
  readonly domain: string;
};

type PuniRefused = { readonly refusal: PuniNamedErrorBody };

type PuniConnectionAnswer =
  | {
      readonly connection: Pick<PuniSsoConnectionSettings, 'id' | 'domain' | 'domainVerified'> & {
        readonly protocol: PuniSsoConnectionSettings['protocol'];
      };
    }
  | PuniRefused;

function refuse(error: string, description: string): PuniRefused {
  return { refusal: { error, error_description: description } };
}

const notFound = refuse('sso-connection-not-found', 'the organization has no such connection');
const lastConnection = refuse(
  'last-sso-connection',
  "under enforced SSO the organization's last connection is how its people sign in: register another, or end enforcement, first",
);

function actorOf({ person, session }: PuniActor) {
  return { actor: { kind: 'person', id: person } as const, session };
}

async function isPermitted({ memberships }: PuniSsoManagementPorts, actor: PuniActor) {
  const { organization, person } = actor;
  return mayManageSso((await memberships.byKey({ organization, person }))?.role);
}

/**
 * Registers as `registerOidcConnection` and `registerSamlConnection` do, keeping each SAML signing
 * certificate's notAfter and the log row in their transaction. Only the request's values are
 * registered, so never overrideUserInfo, IdP-initiated sign-in or back-channel logout.
 */
export async function registerSsoConnection(
  ports: PuniSsoManagementPorts & PuniRegistrars,
  request: PuniSsoRegistration,
): Promise<PuniRegistrationAnswer> {
  const { id, organization, session } = request;
  // A connection added adds a way in, and takes none away, so this is read before it alone.
  const enforced = await ports.enforcedSettingsRefusal({ session, organization });
  if (enforced !== undefined) return { refusal: enforced };
  const logRegistration = (protocol: string) =>
    recordActivity(ports, {
      organization,
      ...actorOf(request),
      action: 'sso-connection.register',
      target: `sso-connection:${id}`,
      summary: `registered ${protocol} at ${request.domain}`,
    });
  if ('discoveryUrl' in request) {
    return registerOidcConnection(ports, request, {
      recordRegistration: () => logRegistration('OIDC'),
    });
  }
  return registerSamlConnection(ports, request, {
    recordRegistration: async ({ certificates }) => {
      await ports.idpCertificates.replaceOfConnection(id, certificates);
      await logRegistration('SAML');
    },
  });
}

interface PuniDescribedChange {
  readonly change: PuniSsoConnectionChange;
  readonly isIdentityChanged: boolean;
  readonly certificates?: readonly PuniCertificateFacts[] | undefined;
}

const otherProtocol = (protocol: string) =>
  refuse('sso-protocol-mismatch', `the connection is of ${protocol}: give its values`);

async function describeChange(
  ports: PuniSsoManagementPorts,
  found: PuniSsoConnectionSettings,
  update: PuniOidcConnectionUpdate | PuniSamlConnectionUpdate,
  signal: AbortSignal,
): Promise<PuniDescribedChange | PuniRefused> {
  const { id } = found;
  const isSaml = 'metadataUrl' in update || 'metadataXml' in update;
  if (found.protocol === 'saml') {
    if (!isSaml) {
      if (Object.keys(update).some((name) => name !== 'domain')) return otherProtocol('SAML');
      const change = { id, protocol: 'saml', domain: update.domain } as const;
      return { change, isIdentityChanged: false };
    }
    const { value: provider, problem } = await describeSamlProvider(ports, update, signal);
    if (provider === undefined) return refuseProvider(problem);
    const { entityId, signInUrl, signingCertificates, certificates } = provider;
    const change = {
      id,
      protocol: 'saml',
      domain: update.domain,
      provider: { entityId, signInUrl, signingCertificates },
    } as const;
    const isIdentityChanged = isIdentityChange(found.identity, { entityId, signInUrl });
    return { change, isIdentityChanged, certificates };
  }
  if (isSaml) return otherProtocol('OIDC');
  const { discoveryUrl, clientId, clientSecret, domain } = update;
  let provider: Extract<PuniSsoConnectionChange, { protocol: 'oidc' }>['provider'];
  if (discoveryUrl !== undefined) {
    const discovered = await discoverOidcProvider(ports, { discoveryUrl, signal });
    if (discovered.value === undefined) return refuseProvider(discovered.problem);
    provider = { ...discovered.value, discoveryUrl };
  }
  const change = { id, protocol: 'oidc', domain, provider, clientId, clientSecret } as const;
  // A new provider's settings replace the stored ones whole, so a UserInfo endpoint it lacks is dropped.
  const isUserInfoChanged =
    provider !== undefined && provider.userInfoEndpoint !== found.identity.userInfoEndpoint;
  const isIdentityChanged =
    isUserInfoChanged ||
    isIdentityChange(found.identity, {
      clientId,
      issuer: provider?.issuer,
      discoveryUrl: provider?.discoveryUrl,
      authorizationEndpoint: provider?.authorizationEndpoint,
      tokenEndpoint: provider?.tokenEndpoint,
      jwksEndpoint: provider?.jwksEndpoint,
      userInfoEndpoint: provider?.userInfoEndpoint,
    });
  return { change, isIdentityChanged };
}

/** Under the plugin's connection row: organization:<id>, the domains written, and only then reads. */
async function refusalUnderLocks(
  ports: PuniSsoManagementPorts,
  actor: PuniActor,
  { domains, isLeavingDomain }: { domains: readonly string[]; isLeavingDomain: boolean },
): Promise<PuniRefused | undefined> {
  const { organization } = actor;
  await ports.locks.lock(`organization:${organization}`);
  for (const domain of [...new Set(domains)].sort()) await ports.locks.lock(`domain:${domain}`);
  if (!(await isPermitted(ports, actor))) return notPermitted;
  const enforced = await ports.enforcedSettingsRefusal({ session: actor.session, organization });
  if (enforced !== undefined) return { refusal: enforced };
  if (!isLeavingDomain) return undefined;
  const state = await ports.rollouts.stateOf(organization);
  const connections = (await ports.ssoConnections.idsOfOrganization(organization)).length;
  return isLastEnforcingConnection({ state, connections }) ? lastConnection : undefined;
}

/** The plugin answers every failure of its guard as one conflict, so the guard keeps its refusal. */
async function changeGuarded(
  change: (guard: () => Promise<void>) => Promise<void>,
  guardWork: () => Promise<PuniRefused | undefined>,
): Promise<PuniRefused | undefined> {
  let outcome: PuniRefused | { readonly failure: unknown } | undefined;
  try {
    await change(async () => {
      try {
        const refused = await guardWork();
        if (refused === undefined) return;
        outcome = refused;
        throw new PuniSsoChangeRefused({ details: { error: refused.refusal.error } });
      } catch (cause) {
        outcome ??= { failure: cause };
        throw cause;
      }
    });
  } catch (cause) {
    if (outcome === undefined) throw cause;
  }
  if (outcome === undefined) return undefined;
  if ('failure' in outcome) throw outcome.failure;
  return outcome;
}

/**
 * The plugin unverifies a connection whose domain changes; this marks it where it is held, if a
 * change since has not moved it on.
 */
function markIfHeld(
  ports: PuniSsoManagementPorts,
  { id, organization, domain }: Pick<PuniSsoConnectionSettings, 'id' | 'organization' | 'domain'>,
): Promise<boolean> {
  return ports.transactionRunner.run(async () => {
    await ports.ssoConnections.lock(id);
    await ports.locks.lock(`organization:${organization}`);
    await ports.locks.lock(`domain:${domain}`);
    if ((await ports.ssoConnections.settingsOf(id))?.domain !== domain) return false;
    const claim = await ports.domainClaims.verifiedClaimOf(domain);
    const isHeld = claim?.organization === organization;
    if (isHeld) await ports.ssoConnections.markDomainVerified(id);
    return isHeld;
  });
}

function summaryOf(
  { change, isIdentityChanged, certificates }: PuniDescribedChange,
  unlinked: number,
): string {
  const changed = [
    change.domain !== undefined && `domain ${change.domain}`,
    change.provider !== undefined && 'provider',
    change.protocol === 'oidc' && change.clientId !== undefined && 'client id',
    change.protocol === 'oidc' && change.clientSecret !== undefined && 'client secret',
    certificates !== undefined && `${String(certificates.length)} signing certificates`,
    isIdentityChanged && `the provider's identity, which unlinked ${String(unlinked)} identities`,
  ].filter(Boolean);
  return `changed ${changed.join(', ')}`;
}

/** Unlinks every identity of the connection, and tells its organization of each member's. */
async function unlinkMembers(
  ports: PuniSsoManagementPorts,
  { organization }: PuniActor,
  connection: string,
): Promise<number> {
  await queueLinkedStatesOfConnection(ports, { organization, connection });
  return ports.linkedIdentities.unlinkConnection(connection);
}

export async function updateSsoConnection(
  ports: PuniSsoManagementPorts & { readonly ssoConnectionChanger: PuniSsoConnectionChanger },
  { connection, signal, organization, person, session, ...update }: PuniSsoUpdate,
): Promise<PuniConnectionAnswer> {
  const actor = { organization, person, session };
  const found = await ports.ssoConnections.settingsOf(connection);
  if (found?.organization !== organization) return notFound;
  if (!(await isPermitted(ports, actor))) return notPermitted;
  const described = await describeChange(ports, found, update, signal);
  if ('refusal' in described) return described;
  const { change, isIdentityChanged, certificates } = described;
  const domain = change.domain ?? found.domain;
  const isMoving = domain !== found.domain;
  const refused = await changeGuarded(
    (guard) => ports.ssoConnectionChanger.update(change, guard),
    async () => {
      const domains = isMoving ? [found.domain, domain] : [];
      const refusal = await refusalUnderLocks(ports, actor, { domains, isLeavingDomain: isMoving });
      if (refusal !== undefined) return refusal;
      const unlinked = isIdentityChanged ? await unlinkMembers(ports, actor, connection) : 0;
      if (certificates !== undefined) {
        await ports.idpCertificates.replaceOfConnection(connection, certificates);
      }
      if (isMoving) await ports.domainClaims.forgetDiscoveryConnection(connection);
      await recordActivity(ports, {
        organization,
        ...actorOf(actor),
        action: 'sso-connection.update',
        target: `sso-connection:${connection}`,
        summary: summaryOf(described, unlinked),
      });
      return undefined;
    },
  );
  if (refused !== undefined) return refused;
  const domainVerified = isMoving
    ? await markIfHeld(ports, { id: connection, organization, domain })
    : found.domainVerified;
  const { protocol } = found;
  return { connection: { id: connection, domain, domainVerified, protocol } };
}

export async function deleteSsoConnection(
  ports: PuniSsoManagementPorts & { readonly ssoConnectionChanger: PuniSsoConnectionChanger },
  { connection, ...actor }: PuniSsoDeletion,
): Promise<{ readonly deleted: string } | PuniRefused> {
  const { organization } = actor;
  const found = await ports.ssoConnections.settingsOf(connection);
  if (found?.organization !== organization) return notFound;
  if (!(await isPermitted(ports, actor))) return notPermitted;
  const refused = await changeGuarded(
    (guard) => ports.ssoConnectionChanger.remove(connection, guard),
    async () => {
      const domains = [found.domain];
      const refusal = await refusalUnderLocks(ports, actor, { domains, isLeavingDomain: true });
      if (refusal !== undefined) return refusal;
      // The plugin then deletes the identities linked through it.
      await queueLinkedStatesOfConnection(ports, { organization, connection });
      await ports.idpCertificates.removeOfConnection(connection);
      await ports.domainClaims.forgetDiscoveryConnection(connection);
      await recordActivity(ports, {
        organization,
        ...actorOf(actor),
        action: 'sso-connection.delete',
        target: `sso-connection:${connection}`,
        summary: `deleted the connection at ${found.domain}`,
      });
      return undefined;
    },
  );
  return refused ?? { deleted: connection };
}

export async function nameDiscoveryConnection(
  ports: PuniSsoManagementPorts,
  { connection, domain, ...actor }: PuniDiscoveryNaming,
): Promise<
  { readonly named: { readonly domain: string; readonly connection: string } } | PuniRefused
> {
  const { organization } = actor;
  const elsewhere = refuse('sso-connection-elsewhere', `the connection is not at ${domain}`);
  const found = await ports.ssoConnections.settingsOf(connection);
  if (found?.organization !== organization) return notFound;
  if (found.domain !== domain) return elsewhere;
  return ports.transactionRunner.run(async () => {
    await ports.ssoConnections.lock(connection);
    await ports.locks.lock(`organization:${organization}`);
    await ports.locks.lock(`domain:${domain}`);
    if (!(await isPermitted(ports, actor))) return notPermitted;
    const enforced = await ports.enforcedSettingsRefusal({ session: actor.session, organization });
    if (enforced !== undefined) return { refusal: enforced };
    if ((await ports.ssoConnections.settingsOf(connection))?.domain !== domain) return elsewhere;
    const claim = await ports.domainClaims.byKey({ organization, domain });
    if (claim?.state !== 'verified') {
      return refuse('domain-not-verified', `the organization holds ${domain} unverified`);
    }
    await ports.domainClaims.nameDiscoveryConnection({ organization, domain, connection });
    await recordActivity(ports, {
      organization,
      ...actorOf(actor),
      action: 'domain.discovery-connection',
      target: `domain:${domain}`,
      summary: `home realm discovery sends people at ${domain} to the connection ${connection}`,
    });
    return { named: { domain, connection } };
  });
}
