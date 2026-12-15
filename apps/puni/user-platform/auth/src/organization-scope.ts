import { refusePaths } from './refuse-paths';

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
  '/sso/delete-provider',
] as const;

/** No guard reads a live self grant on these routes yet, so each is refused. */
export const organizationScopeHook = refusePaths(organizationScopedPaths, {
  error: 'self-grant-required',
  error_description: 'this needs a live self grant for the organization: select it first',
});
