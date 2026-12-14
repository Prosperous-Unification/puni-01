import { accessCatalogue, type PuniOrganizationRole } from './catalogue';

interface PuniNamedRefusal {
  readonly outcome: 'refused';
  readonly error: string;
  readonly reason: string;
}

/** What a sign-in through an organization's identity provider comes to; `refused` writes nothing. */
export type PuniSsoResolution =
  | { readonly outcome: 'create' }
  | { readonly outcome: 'link'; readonly person: string }
  | PuniNamedRefusal;

/** A link intent as it is found when the browser comes back. */
export interface PuniIntentFacts {
  readonly person: string;
  /** Of the organization of the connection. */
  readonly isMember: boolean;
  /** The session it was made from, where it was made from one. */
  readonly session: { readonly id: string; readonly isLive: boolean } | undefined;
}

export interface PuniSsoFacts {
  /** The organization of the connection the sign-in came through. */
  readonly organization: string;
  /** The organization that holds the domain of the reported address, verified now. */
  readonly domainHolder: string | undefined;
  /** Whether the provider says outright that the address is not verified. */
  readonly isEmailDenied: boolean;
  /** The person the provider's subject is already linked to. */
  readonly linkedPerson: string | undefined;
  /** The person whose account has the reported address. */
  readonly addressOwner: string | undefined;
  /** The live session of the browser that came back. */
  readonly browserSession: { readonly id: string; readonly person: string } | undefined;
}

function refuse(error: string, reason: string): PuniNamedRefusal {
  return { outcome: 'refused', error, reason };
}

/** The domain of `address`, in lower case, or nothing where it has none. */
export function emailDomainOf(address: string): string | undefined {
  return /^[^\s@]+@([^\s@]+)$/u.exec(address)?.[1]?.toLowerCase();
}

/** Whether any of the provider's `claims` denies the address. One left out is no denial. */
export function isEmailDeniedBy(claims: readonly Readonly<Record<string, unknown>>[]): boolean {
  return claims.some(({ email_verified: said }) => {
    if (said === undefined || said === null) return false;
    return said !== true && said !== 'true';
  });
}

function refuseOutsideDomains({ domainHolder, organization }: PuniSsoFacts) {
  if (domainHolder === organization) return undefined;
  return refuse(
    'sso-email-outside-domains',
    "the email address is at no verified domain of the connection's organization",
  );
}

/**
 * Whom a sign-in without a link intent is for. An account with the reported address is never linked
 * for its address alone: whoever runs the provider could report any address, and so take it over.
 */
export function decideSsoSignIn(facts: PuniSsoFacts): PuniSsoResolution {
  const { linkedPerson, isEmailDenied, addressOwner } = facts;
  const outside = refuseOutsideDomains(facts);
  if (outside !== undefined) return outside;
  if (linkedPerson !== undefined) return { outcome: 'link', person: linkedPerson };
  if (isEmailDenied) {
    return refuse(
      'sso-email-not-verified',
      "the identity provider says the email address is not verified: the provider's administrator must mark it verified there",
    );
  }
  if (addressOwner === undefined) return { outcome: 'create' };
  return refuse(
    'sso-account-not-linked',
    'an account has this email address: sign in the old way and link',
  );
}

/** An intent follows its person and not the browser, where somebody else may have signed in since. */
function isBrowserOf(
  { person, session }: PuniIntentFacts,
  browserSession: PuniSsoFacts['browserSession'],
): boolean {
  if (session !== undefined) return session.isLive && browserSession?.id === session.id;
  return browserSession === undefined || browserSession.person === person;
}

/** Also what a sign-in comes to whose intent another one spent first. */
export const endedIntent = refuse(
  'sso-link-intent-ended',
  'the link was used, has expired, or lost its session or membership: start it again',
);

/** Whom a sign-in that carries a link intent is for, if it then spends the intent; a refusal spends none. */
export function decideSsoLink(
  facts: PuniSsoFacts,
  intent: PuniIntentFacts | undefined,
): Exclude<PuniSsoResolution, { readonly outcome: 'create' }> {
  const { linkedPerson, addressOwner, browserSession } = facts;
  const outside = refuseOutsideDomains(facts);
  if (outside !== undefined) return outside;
  if (intent === undefined || !intent.isMember || !isBrowserOf(intent, browserSession)) {
    return endedIntent;
  }
  const { person } = intent;
  if (linkedPerson !== undefined && linkedPerson !== person) {
    return refuse(
      'sso-identity-linked-elsewhere',
      'this identity is already linked to another account: sign in with it, or link another one',
    );
  }
  // That person's next sign-in here would else land in the account of `person`.
  if (addressOwner !== undefined && addressOwner !== person) {
    return refuse(
      'sso-email-of-another-account',
      'the email address the identity provider reports is that of another account',
    );
  }
  return { outcome: 'link', person };
}

export function mayManageSso(role: PuniOrganizationRole | undefined): boolean {
  return role !== undefined && accessCatalogue.roles[role].includes('sso.manage');
}
