import { createAuthClient } from 'better-auth/react';

/** Auth answers on the page's own origin, through the fe's server, under its default /api/auth. */
export const authClient = createAuthClient();
