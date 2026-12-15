import type { PuniHomeRealmBody } from '@puni-monorepo/user-platform-contracts';

export const socialProviders = ['google', 'github', 'microsoft'] as const;

export type PuniSocialProvider = (typeof socialProviders)[number];

export function isSocialProvider(name: string): name is PuniSocialProvider {
  return socialProviders.some((provider) => provider === name);
}

export const providerNames: Readonly<Record<PuniSocialProvider, string>> = {
  google: 'Google',
  github: 'GitHub',
  microsoft: 'Microsoft',
};

export type PuniSignInMethod =
  'sso' | 'another-way' | 'link-only' | 'password' | 'passkey' | PuniSocialProvider;

const everyOtherWay = ['password', ...socialProviders, 'passkey'] as const;

/**
 * The ways in the page offers for the lookup's answer `realm`: under enforcement only the
 * organization's sign-in and the link-only path of an account made before it, and none where the
 * lookup refuses because no one connection is named.
 */
export function signInMethodsOf(
  realm: PuniHomeRealmBody,
  { isAnotherWayChosen }: { readonly isAnotherWayChosen: boolean },
): readonly PuniSignInMethod[] {
  if (realm.signIn === 'none') return [];
  if (realm.signIn === 'any') return everyOtherWay;
  if (realm.rollout === 'enforced') return ['sso', 'link-only'];
  return isAnotherWayChosen ? ['sso', ...everyOtherWay] : ['sso', 'another-way'];
}
