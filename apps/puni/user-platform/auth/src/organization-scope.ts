import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { admitBySelfGrant } from '@puni-monorepo/user-platform-organizations';
import type {
  PuniInvitationRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';

/** The plugins' routes that name an organization or derive one from the session or a row. */
export const organizationScopedPaths = [
  '/organization/update',
  '/organization/get-organization',
  '/organization/get-full-organization',
  '/organization/has-permission',
  '/organization/invite-member',
  '/organization/cancel-invitation',
  '/organization/list-invitations',
  '/organization/list-members',
  '/organization/get-active-member',
  '/organization/get-active-member-role',
  '/sso/providers',
  '/sso/get-provider',
] as const;

type ScopedPath = (typeof organizationScopedPaths)[number];

const selfGrantRequired: PuniNamedErrorBody = {
  error: 'self-grant-required',
  error_description: 'this needs a live self grant for the organization: select it first',
};

const organizationIdRequired: PuniNamedErrorBody = {
  error: 'organization-id-required',
  error_description: 'name the organization by its id, not by its slug',
};

interface PuniScopedSession {
  readonly id: string;
  /** better-auth's active organization of the session, which a route takes where none is named. */
  readonly activeOrganization?: string | undefined;
}

export interface PuniOrganizationScope {
  readonly readSession: (headers: Headers) => Promise<PuniScopedSession | undefined>;
  readonly organizationOfInvitation: (invitation: string) => Promise<string | undefined>;
  readonly organizationOfConnection: (connection: string) => Promise<string | undefined>;
  readonly admitBySelfGrant: (key: {
    readonly session: string;
    readonly organization: string;
  }) => Promise<PuniGrant | undefined>;
}

/** The services the scope reads, by their names in auth's container. */
interface PuniOrganizationScopeServices {
  resolve(name: 'auth'): Pick<PuniAuth, 'api'>;
  resolve(name: 'invitations'): Pick<PuniInvitationRepository, 'byId'>;
  resolve(name: 'ssoConnections'): Pick<PuniSsoConnectionRepository, 'byId'>;
}

/** The scope over auth's container, read at each request since better-auth's options come first. */
export function organizationScopeOf(
  servicesOf: () => PuniOrganizationScopeServices,
  selfGrantPortsOf: () => Parameters<typeof admitBySelfGrant>[0],
): PuniOrganizationScope {
  return {
    readSession: async (headers) => {
      const query = { disableRefresh: true, disableCookieCache: true };
      const found = await servicesOf().resolve('auth').api.getSession({ headers, query });
      if (found === null) return undefined;
      // The organization plugin adds the column, which the session's type does not show.
      const active: unknown = Reflect.get(found.session, 'activeOrganizationId');
      return {
        id: found.session.id,
        activeOrganization: typeof active === 'string' ? active : undefined,
      };
    },
    organizationOfInvitation: async (id) =>
      (await servicesOf().resolve('invitations').byId(id))?.organization,
    organizationOfConnection: async (id) =>
      (await servicesOf().resolve('ssoConnections').byId(id))?.organization,
    admitBySelfGrant: (key) => admitBySelfGrant(selfGrantPortsOf(), key),
  };
}

type Fields = Readonly<Record<string, unknown>> | undefined;

const textOf = (fields: Fields, name: string): string | undefined => {
  const value = fields?.[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

interface ScopedRequest {
  readonly path: ScopedPath;
  readonly body: Fields;
  readonly query: Fields;
  readonly session: PuniScopedSession;
}

/** The organization the route acts in, found as the route finds it. */
function organizationOf(
  scope: PuniOrganizationScope,
  { path, body, query, session }: ScopedRequest,
): Promise<string | undefined> {
  const named = (fields: Fields) => textOf(fields, 'organizationId') ?? session.activeOrganization;
  switch (path) {
    case '/organization/cancel-invitation': {
      const invitation = textOf(body, 'invitationId');
      return invitation === undefined
        ? Promise.resolve(undefined)
        : scope.organizationOfInvitation(invitation);
    }
    case '/sso/get-provider': {
      const connection = textOf(query, 'providerId');
      return connection === undefined
        ? Promise.resolve(undefined)
        : scope.organizationOfConnection(connection);
    }
    case '/organization/get-active-member':
      return Promise.resolve(session.activeOrganization);
    // It lists the connections of every organization its person administers, so it is asked for one.
    case '/sso/providers':
      return Promise.resolve(textOf(query, 'organizationId'));
    case '/organization/update':
    case '/organization/has-permission':
    case '/organization/invite-member':
      return Promise.resolve(named(body));
    case '/organization/get-organization':
    case '/organization/get-full-organization':
    case '/organization/list-invitations':
    case '/organization/list-members':
    case '/organization/get-active-member-role':
      return Promise.resolve(named(query));
  }
}

const isScopedPath = (path: string | undefined): path is ScopedPath =>
  (organizationScopedPaths as readonly (string | undefined)[]).includes(path);

/**
 * The before-hook that admits a route of `organizationScopedPaths` only by a live self grant of the
 * session for the organization the route acts in, and moves that grant's last use, which the idle
 * timeout runs from. It refuses where there is no session, no such organization or no such grant,
 * and a slug, which it does not resolve. Hooks run on auth's own calls of these endpoints too.
 */
export function organizationScopeHook(scope: PuniOrganizationScope) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) => isScopedPath(path),
    handler: createAuthMiddleware(async (context) => {
      const { path, body, query } = context as {
        readonly path?: string;
        readonly body?: Fields;
        readonly query?: Fields;
      };
      if (!isScopedPath(path)) return;
      if (textOf(body, 'organizationSlug') ?? textOf(query, 'organizationSlug')) {
        throw context.error('BAD_REQUEST', organizationIdRequired);
      }
      const session = await scope.readSession(context.headers ?? new Headers());
      const organization = session && (await organizationOf(scope, { path, body, query, session }));
      const admitted =
        session !== undefined &&
        organization !== undefined &&
        (await scope.admitBySelfGrant({ session: session.id, organization })) !== undefined;
      if (!admitted) throw context.error('FORBIDDEN', selfGrantRequired);
    }),
  };
}

/** `/sso/providers` answers only the connections of the organization its request names. */
export const organizationProvidersHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === '/sso/providers',
  handler: createAuthMiddleware(async (context) => {
    const listed: unknown = context.context.returned;
    if (typeof listed !== 'object' || listed === null || !('providers' in listed)) return;
    if (!Array.isArray(listed.providers)) return;
    const organization = textOf(context.query as Fields, 'organizationId');
    const isNamed = (provider: unknown) =>
      typeof provider === 'object' &&
      provider !== null &&
      'organizationId' in provider &&
      provider.organizationId === organization;
    return context.json({ providers: listed.providers.filter(isNamed) });
  }),
};
