import { createAuthMiddleware } from 'better-auth/api';
import { microsoft } from 'better-auth/social-providers';
import { recoverySignInMethod } from '@puni-monorepo/user-platform-domain';
import { isSocialProvider } from './linking';
import { isSigningInForRecovery } from './sso-enforcement';
import { requestAnswered } from './sso-round-trip';

/** Of a social sign-in, whose account hooks run before its session; the SSO resolver notes its. */
export function noteSignInAccount({
  providerId,
  accountId,
}: {
  readonly providerId: string;
  readonly accountId: string;
}): Promise<void> {
  const request = requestAnswered();
  if (request !== undefined) request.signInAccount = { providerId, accountId };
  return Promise.resolve();
}

const methodOf = (provider: string) => {
  if (provider === 'credential') return 'password';
  return isSocialProvider(provider) ? 'social' : 'sso';
};

function methodColumnsOf(
  userId: string,
  context: { readonly path?: string | undefined } | null,
): { readonly signInMethod?: string } & Readonly<Record<string, string>> {
  if (context?.path === '/sign-in/email') {
    // better-auth names a password's account by its person.
    return { signInMethod: 'password', signInProviderId: 'credential', signInAccountId: userId };
  }
  if (context?.path === '/passkey/verify-authentication') {
    return { signInMethod: isSigningInForRecovery() ? recoverySignInMethod : 'passkey' };
  }
  const noted = requestAnswered()?.signInAccount;
  if (noted === undefined) return {};
  return {
    signInMethod: methodOf(noted.providerId),
    signInProviderId: noted.providerId,
    signInAccountId: noted.accountId,
  };
}

/**
 * How the session was made. One a sign-in made has just proved its person, so it counts as
 * re-authenticated when made; one a passkey registration or a password change makes does not.
 */
export function signInColumnsOf(
  { userId, createdAt }: { readonly userId: string; readonly createdAt: Date },
  context: { readonly path?: string | undefined } | null,
) {
  const columns = methodColumnsOf(userId, context);
  return columns.signInMethod === undefined
    ? columns
    : { ...columns, reauthenticatedAt: createdAt };
}

/**
 * better-auth's Microsoft provider on the common endpoint, which only decodes the ID token, so binds
 * no tenant; the request notes where its claims did not verify the address.
 */
export function microsoftProviderOf(client: {
  readonly clientId: string;
  readonly clientSecret: string;
}) {
  const options = { ...client, tenantId: 'common' };
  const provider = microsoft(options);
  return {
    ...options,
    getUserInfo: async (token: Parameters<typeof provider.getUserInfo>[0]) => {
      const found = await provider.getUserInfo(token);
      const request = requestAnswered();
      if (request !== undefined && found !== null) {
        request.isEmailUnvouched = !found.user.emailVerified;
      }
      return found;
    },
  };
}

const unvouchedRefusals: readonly (string | null)[] = [
  'account_not_linked',
  'unable_to_link_account',
];

/** Names the refusal of a link by a Microsoft address without a verified-email claim. */
export const unvouchedEmailHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === '/callback/:id',
  // eslint-disable-next-line @typescript-eslint/require-await -- better-auth's hooks are asynchronous
  handler: createAuthMiddleware(async (context) => {
    if (requestAnswered()?.isEmailUnvouched !== true) return;
    const location = context.context.responseHeaders?.get('location') ?? '';
    const [, path = '', query = '', fragment = ''] =
      /^([^?#]*)\??([^#]*)(.*)$/su.exec(location) ?? [];
    const parameters = new URLSearchParams(query);
    if (!unvouchedRefusals.includes(parameters.get('error'))) return;
    parameters.set('error', 'provider-email-unverified');
    parameters.set(
      'error_description',
      'Microsoft did not say it verified this address, so it joins no account: sign in as before, and verify the address by its link',
    );
    context.setHeader('location', `${path}?${parameters.toString()}${fragment}`);
  }),
};
