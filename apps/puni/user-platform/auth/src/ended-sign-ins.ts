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
  /** Holds the person until the running transaction ends, and says why the change may not write. */
  readonly passwordChangeRefusal: (
    request: PuniRequestOfPerson,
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

const sessionRequired: PuniNamedErrorBody = {
  error: 'session-required',
  error_description: 'sign in first',
};

interface HookContext {
  readonly path?: string | undefined;
  readonly context: { readonly session?: { readonly user: { readonly id: string } } | null };
}

/**
 * Of `/change-password`, which reads the session and the old hash first and writes later, in its own
 * transaction: before its first write there, the session's delete with revokeOtherSessions and the
 * account's update otherwise, it holds the person and is refused where a reset ended the sign-ins
 * meanwhile. Holding the person before the sessions keeps a change and a reset from waiting for each
 * other.
 */
export function refuseEndedPasswordChangeOf({ passwordChangeRefusal }: PuniEndedSignIns) {
  return async (_row: unknown, context: HookContext | null): Promise<void> => {
    if (context?.path !== '/change-password') return;
    const person = context.context.session?.user.id;
    const signInNumber = requestAnswered()?.signInNumber;
    const refusal =
      person === undefined
        ? sessionRequired
        : await passwordChangeRefusal({ person, signInNumber });
    if (refusal !== undefined) throw refusalOf(refusal);
  };
}
