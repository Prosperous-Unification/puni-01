import type { OAuthOptions, Scope } from '@better-auth/oauth-provider';
import type { BetterAuthOptions } from 'better-auth';

/** The `verification` option of better-auth, which then hashes what it looks a verification up by. */
export const hashedVerifications = {
  storeIdentifier: 'hashed',
} as const satisfies BetterAuthOptions['verification'];

/** Options of oauth-provider, which hashes and compares clients' secrets itself. */
export const hashedClientSecrets = {
  storeClientSecret: 'hashed',
} as const satisfies Partial<OAuthOptions<readonly Scope[]>>;
