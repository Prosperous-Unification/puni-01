import { type } from 'arktype';
import { createAuthMiddleware } from 'better-auth/api';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import { refusalOf } from './named-refusal';

export interface PuniEnforcement {
  /** Why `address` may sign up or in by no way but its organization's identity provider. */
  readonly enforcementRefusal: (address: string) => Promise<PuniNamedErrorBody | undefined>;
  readonly findPerson: (id: string) => Promise<PuniPerson | undefined>;
}

/**
 * The routes of better-auth that sign somebody up or in by a password, a social provider or its ID
 * token. A passkey's sign-in is enforcement's own, and a sign-in through an organization's identity
 * provider is never refused by it.
 */
const enforcedPaths: readonly (string | undefined)[] = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/callback/:id',
];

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

/** Of `session.create.before`: under enforcement, everywhere, no session but the identity provider's. */
export function refuseEnforcedSessionOf({ enforcementRefusal, findPerson }: PuniEnforcement) {
  return async ({ userId }: { readonly userId: string }, context: HookContext): Promise<void> => {
    if (!enforcedPaths.includes(context?.path)) return;
    const person = await findPerson(userId);
    const refusal = person && (await enforcementRefusal(person.email));
    if (refusal !== undefined) throw refusalOf(refusal);
  };
}
