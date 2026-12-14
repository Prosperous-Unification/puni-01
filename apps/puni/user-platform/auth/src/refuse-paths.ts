import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

/** A before-hook that refuses every route of `paths`, on auth's own calls too. */
export function refusePaths(paths: readonly string[], refusal: PuniNamedErrorBody) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) =>
      path !== undefined && paths.includes(path),
    // eslint-disable-next-line @typescript-eslint/require-await -- better-auth's hooks are asynchronous
    handler: createAuthMiddleware(async (context) => {
      throw context.error('FORBIDDEN', refusal);
    }),
  };
}
