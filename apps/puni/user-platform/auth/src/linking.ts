import { type BetterAuthOptions, type DBAdapter, getCurrentAdapter } from 'better-auth';
import type { linkingGuardHook } from '@puni-monorepo/user-platform-identity';
import type { PuniEndedSignIns } from './ended-sign-ins';
import type { PuniEnforcement } from './sso-enforcement';
import { PuniLinkingUnguarded } from './failures';
import { logFailure } from './log-failure';
import { refusalOf } from './named-refusal';
import type { PuniAuthSettings } from './settings';
import { isCreatedByScim } from './scim-provisioning';
import { requestAnswered } from './sso-round-trip';

export interface PuniLinkingGuard extends PuniEndedSignIns, PuniEnforcement {
  readonly judgeLink: ReturnType<typeof linkingGuardHook>;
  /** Takes the organization that holds the address's domain verified, before the account is written. */
  readonly lockDomainHolder: (address: string) => Promise<void>;
  /** Joins a person just made, whose address is verified, by the join policy of that organization. */
  readonly joinByPolicy: (person: string) => Promise<void>;
  /** The adapter better-auth has outside a transaction. */
  readonly authAdapter: () => DBAdapter;
}

interface NewAccount {
  readonly id: string;
  readonly userId: string;
  readonly providerId: string;
}

const socialProviders: Readonly<Record<keyof PuniAuthSettings['socialClients'], true>> = {
  google: true,
  github: true,
  microsoft: true,
};
export const isSocialProvider = (provider: string) => Object.hasOwn(socialProviders, provider);

/**
 * Every account of an address that counts as joined by it. A provider's address is trusted only
 * where it says it verified it, so none is trusted by name. An account that never proved its own is
 * joined too, which is safe only behind the guard that cleans it first.
 */
export const accountLinking = {
  enabled: true,
  trustedProviders: [],
  allowDifferentEmails: false,
  requireLocalEmailVerified: false,
} satisfies NonNullable<BetterAuthOptions['account']>['accountLinking'];

const guardingHooks = new WeakSet<object>();

/** Fails the start-up of an auth that links accounts without the guard. */
export function assertLinkingGuarded({ account, databaseHooks }: BetterAuthOptions): void {
  if (account?.accountLinking?.enabled === false) return;
  const hook = databaseHooks?.account?.create?.before;
  if (hook === undefined || !guardingHooks.has(hook)) {
    throw new PuniLinkingUnguarded({ details: {} });
  }
}

/** The addresses of the people that a transaction not yet committed has made, whom nobody else knows. */
function createNewPeople({ authAdapter, findPerson }: PuniLinkingGuard) {
  const addresses = new WeakMap<object, Set<string>>();
  const readTransaction = async () => {
    const adapter = await getCurrentAdapter(authAdapter());
    return adapter === authAdapter() ? undefined : adapter;
  };
  return {
    note: async ({ email }: { readonly email: string }): Promise<void> => {
      const transaction = await readTransaction();
      if (transaction === undefined) return;
      const noted = addresses.get(transaction) ?? new Set();
      addresses.set(transaction, noted.add(email));
    },
    has: async (id: string): Promise<boolean> => {
      const transaction = await readTransaction();
      const noted = transaction && addresses.get(transaction);
      if (noted === undefined) return false;
      const person = await findPerson(id);
      return person !== undefined && noted.has(person.email);
    },
  };
}

/** better-auth's hooks by which the guard sees a person made and an account linked to one. */
export function linkingHooksOf(guard: PuniLinkingGuard) {
  const newPeople = createNewPeople(guard);

  const guardLink = async (
    { userId: person, providerId: provider }: NewAccount,
    context: { readonly path?: string | undefined } | null,
  ): Promise<void> => {
    // No route gives an existing person a password but a reset, which itself ends their sign-ins.
    if (provider === 'credential') return;
    if (await newPeople.has(person)) {
      // The first account of a person made by a social or SSO sign-in; SCIM makes its own members.
      if (!isCreatedByScim(context)) await guard.joinByPolicy(person);
      return;
    }
    const request = requestAnswered();
    if (!isSocialProvider(provider)) {
      // The resolver held the person when it let the connection link them, and it names nobody else.
      if (request?.linkedPerson === person) return;
      throw refusalOf({
        error: 'sso-account-not-linked',
        error_description: 'an account has this email address: sign in the old way and link',
      });
    }
    // Under enforcement no social account is a way in, so none is linked either.
    const linked = await guard.findPerson(person);
    const enforced = linked && (await guard.enforcementRefusal(linked.email));
    if (enforced !== undefined) throw refusalOf(enforced);
    const judging = guard.judgeLink({ person, provider, signInNumber: request?.signInNumber });
    const verdict = await judging.catch((cause: unknown) => {
      logFailure('an account could not be cleaned before a link', cause);
      const error_description =
        'the account is not ready to join: verify its address by link, or reset its password';
      return { refusal: { error: 'account-not-cleaned', error_description } };
    });
    if ('refusal' in verdict) throw refusalOf(verdict.refusal);
    if (request !== undefined) request.signInNumber = verdict.signInNumber;
  };
  guardingHooks.add(guardLink);

  /** The guard's lock ended before better-auth wrote the link, so an end in between is found here. */
  const refuseEndedLink = async ({ id, userId: person, providerId }: NewAccount): Promise<void> => {
    const signInNumber = requestAnswered()?.signInNumber;
    if (!isSocialProvider(providerId) || signInNumber === undefined) return;
    const refusal = await guard.removeIfEnded({ person, signInNumber }, { kind: 'accounts', id });
    if (refusal !== undefined) throw refusalOf(refusal);
  };

  return { notePerson: newPeople.note, guardLink, refuseEndedLink };
}
