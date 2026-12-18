import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createAuthClient } from 'better-auth/react';

/**
 * Signs in, carrying on the signed query of an authorization that auth sent the browser here
 * from, so that auth goes on with that authorization once the person is in.
 */
export const signInClient = createAuthClient({ plugins: [oauthProviderClient()] });
