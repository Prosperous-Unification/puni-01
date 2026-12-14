import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniRequestOfPerson } from '@puni-monorepo/user-platform-identity';
import { refusalOf } from './named-refusal';
import { requestAnswered } from './sso-round-trip';

/** The routes of better-auth that may let somebody in, or add or change a way in. */
const waysInPaths: readonly (string | undefined)[] = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/callback/:id',
  '/link-social',
  '/sso/callback',
  '/sso/callback/:providerId',
  '/sso/saml2/sp/acs/:providerId',
  '/passkey/verify-authentication',
  '/passkey/verify-registration',
  '/verify-email',
  '/reset-password',
  '/set-password',
  '/change-password',
];

export interface PuniEndedSignIns {
  readonly readSignInNumber: () => Promise<number>;
  /** Removes the session or account `written` where the sign-ins of its person ended meanwhile. */
  readonly removeIfEnded: (
    request: PuniRequestOfPerson,
    written: { readonly kind: 'sessions' | 'accounts'; readonly id: string },
  ) => Promise<PuniNamedErrorBody | undefined>;
}

/** Keeps the number the request began with, also where auth calls such a route for it later. */
export function signInNumberHookOf({ readSignInNumber }: PuniEndedSignIns) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) => waysInPaths.includes(path),
    handler: createAuthMiddleware(async () => {
      const request = requestAnswered();
      if (request !== undefined) request.signInNumber ??= await readSignInNumber();
    }),
  };
}

/** The session is there already, since only its own commit tells it from one the end removed. */
export function refuseEndedSessionOf({ removeIfEnded }: PuniEndedSignIns) {
  return async ({ id, userId: person }: { readonly id: string; readonly userId: string }) => {
    const signInNumber = requestAnswered()?.signInNumber;
    const refusal = await removeIfEnded({ person, signInNumber }, { kind: 'sessions', id });
    if (refusal !== undefined) throw refusalOf(refusal);
  };
}
