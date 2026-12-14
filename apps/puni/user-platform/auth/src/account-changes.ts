import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

/** The routes of better-auth that change an account. Auth's own ask the same rule themselves. */
export const accountChangePaths = [
  '/change-password',
  '/update-user',
  '/link-social',
  '/unlink-account',
  '/passkey/generate-register-options',
  '/passkey/update-passkey',
  '/passkey/delete-passkey',
] as const;

/** Disabled, but hooks run on auth's own calls too. */
const guardedPaths: readonly (string | undefined)[] = [
  ...accountChangePaths,
  '/passkey/verify-registration',
];

/**
 * better-auth does not ask how a session was made before it changes the account. `readRefusal` says
 * why the session of `headers` may not, and nothing where there is none, which the route refuses.
 */
export function accountChangeHookOf(
  readRefusal: (headers: Headers) => Promise<PuniNamedErrorBody | undefined>,
) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) => guardedPaths.includes(path),
    handler: createAuthMiddleware(async (context) => {
      const refusal = await readRefusal(context.headers ?? new Headers());
      if (refusal !== undefined) throw context.error('FORBIDDEN', refusal);
    }),
  };
}
