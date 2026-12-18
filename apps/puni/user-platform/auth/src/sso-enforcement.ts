import { AsyncLocalStorage } from 'node:async_hooks';
import { type } from 'arktype';
import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import { refusalOf } from './named-refusal';

export interface PuniEnforcement {
  /** Why `address` may sign up or in by no way but its organization's identity provider. */
  readonly enforcementRefusal: (address: string) => Promise<PuniNamedErrorBody | undefined>;
  /** Why a passkey may not sign the person in as its first factor. */
  readonly passkeySignInRefusal: (person: string) => Promise<PuniNamedErrorBody | undefined>;
  readonly findPerson: (id: string) => Promise<PuniPerson | undefined>;
  /** Why the person may not recover the organization by their passkey. */
  readonly recoveryRefusal: (asked: {
    readonly organization: string;
    readonly person: string;
  }) => Promise<PuniNamedErrorBody | undefined>;
}

const passkeySignInPath = '/passkey/verify-authentication';

/**
 * The routes of better-auth that sign somebody up or in by a password, a social provider or its ID
 * token, or a passkey as the first factor. A sign-in through an organization's identity provider is
 * never refused by it, nor an owner's passkey sign-in that auth's recovery route asks for.
 */
const enforcedPaths: readonly (string | undefined)[] = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/callback/:id',
  passkeySignInPath,
];

const recoveries = new AsyncLocalStorage<string>();

/** Whether the session being made is that of an owner's recovery, which confines it. */
export function isSigningInForRecovery(): boolean {
  return recoveries.getStore() !== undefined;
}

/** Runs `signIn`, the passkey sign-in of an owner's recovery of `organization`, which is no first factor. */
export function signInForRecovery<Answer>(organization: string, signIn: () => Promise<Answer>) {
  return recoveries.run(organization, signIn);
}

const emailBody = type({ email: 'string' });

/**
 * Refuses an email sign-up at an enforcing domain by the address it asks for, before anything is
 * looked up by it, so that an address with an account and one without answer alike.
 */
export function enforcedSignUpHookOf({ enforcementRefusal }: PuniEnforcement) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) => path === '/sign-up/email',
    handler: createAuthMiddleware(async ({ body }) => {
      const given = emailBody(body);
      // A body with no address is refused by the endpoint's own check.
      if (given instanceof type.errors) return;
      const refusal = await enforcementRefusal(given.email);
      if (refusal !== undefined) throw refusalOf(refusal);
    }),
  };
}

type HookContext = { readonly path?: string | undefined } | null;

/** Of better-auth's `user.create.before`: a social sign-up at an enforcing domain makes nobody. */
export function refuseEnforcedPersonOf({ enforcementRefusal }: PuniEnforcement) {
  return async ({ email }: { readonly email: string }, context: HookContext): Promise<void> => {
    if (!enforcedPaths.includes(context?.path)) return;
    const refusal = await enforcementRefusal(email);
    if (refusal !== undefined) throw refusalOf(refusal);
  };
}

/**
 * Of `session.create.before`: under enforcement, everywhere, no session but the identity provider's,
 * and an owner's for the recovery they asked for.
 */
export function refuseEnforcedSessionOf({
  enforcementRefusal,
  passkeySignInRefusal,
  findPerson,
  recoveryRefusal,
}: PuniEnforcement) {
  return async ({ userId }: { readonly userId: string }, context: HookContext): Promise<void> => {
    if (!enforcedPaths.includes(context?.path)) return;
    const organization = recoveries.getStore();
    if (organization !== undefined) {
      const refused = await recoveryRefusal({ organization, person: userId });
      if (refused !== undefined) throw refusalOf(refused);
      return;
    }
    if (context?.path === passkeySignInPath) {
      const refused = await passkeySignInRefusal(userId);
      if (refused !== undefined) throw refusalOf(refused);
      return;
    }
    const person = await findPerson(userId);
    const refusal = person && (await enforcementRefusal(person.email));
    if (refusal !== undefined) throw refusalOf(refusal);
  };
}
