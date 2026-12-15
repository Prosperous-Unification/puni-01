import { accessCatalogue, type PuniOrganizationRole } from './catalogue';

export interface PuniNamedRefusal {
  readonly outcome: 'refused';
  readonly error: string;
  readonly reason: string;
}

/** What a sign-in through an organization's identity provider comes to; `refused` writes nothing. */
export type PuniSsoResolution =
  | { readonly outcome: 'create' }
  | {
      readonly outcome: 'link';
      readonly person: string;
      /** The sign-in counter as a cleanup of the account left it, where one ran. */
      readonly signInNumber?: number;
    }
  | PuniNamedRefusal;

/** What a sign-in without an intent comes to before the account it takes over is cleaned. */
export type PuniSsoSignInDecision =
  PuniSsoResolution | { readonly outcome: 'take-over'; readonly person: string };

/** A link intent as it is found when the browser comes back. */
export interface PuniIntentFacts {
  readonly person: string;
  /** Of the organization of the connection. */
  readonly isMember: boolean;
  /** The session it was made from, where it was made from one. */
  readonly session: { readonly id: string; readonly isLive: boolean } | undefined;
  /** The SAML AuthnRequest it was sent out with. */
  readonly authnRequest: string | undefined;
}

/** How a browser comes back from an identity provider. */
export interface PuniReturnFacts {
  /** The live session of the browser. */
  readonly browserSession: { readonly id: string; readonly person: string } | undefined;
  /** Whether the browser shows the cookie auth gave the one that left for the provider. */
  readonly isStartingBrowser: boolean;
  /** The SAML AuthnRequest that the provider's checked response answers. */
  readonly authnRequest?: string | undefined;
}

export interface PuniSsoFacts extends PuniReturnFacts {
  /** The organization of the connection the sign-in came through. */
  readonly organization: string;
  /** The organization that holds the domain of the reported address, verified now. */
  readonly domainHolder: string | undefined;
  /** Whether the provider says outright that the address is not verified. */
  readonly isEmailDenied: boolean;
  /** The person the provider's subject is already linked to. */
  readonly linkedPerson: string | undefined;
  /** Where the subject is not linked: whom the organization's directory provisioned as it. */
  readonly provisionedPerson: string | undefined;
  /** The person whose account has the reported address. */
  readonly addressOwner: string | undefined;
  /** Whether anybody ever proved the address of that account; one left out counts as proven. */
  readonly addressOwnerProof?: 'verified' | 'never-verified' | undefined;
}

export function refuse(error: string, reason: string): PuniNamedRefusal {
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

/** What the provider calls the person in `claim`, where that is one text. */
export function externalIdOf(
  signedClaims: Readonly<Record<string, unknown>>,
  claim: string,
): string | undefined {
  const said = signedClaims[claim];
  const value: unknown = Array.isArray(said) && said.length === 1 ? said[0] : said;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function refuseOutsideDomains({ domainHolder, organization }: PuniSsoFacts) {
  if (domainHolder === organization) return undefined;
  return refuse(
    'sso-email-outside-domains',
    "the email address is at no verified domain of the connection's organization",
  );
}

/** What a sign-in comes to that reports the proven address of an account it is not linked to. */
export function accountNotLinkedRefusal(): PuniNamedRefusal {
  return refuse(
    'sso-account-not-linked',
    'an account has this email address: sign in the old way and link',
  );
}

/**
 * Whom a sign-in without a link intent is for. An account with the reported address is never linked
 * for its address alone: whoever runs the provider could report any address, and so take it over.
 * One whose address nobody ever proved counts as absent, since the address is unique and that account
 * cannot be left aside: the sign-in takes it over once it is cleaned.
 */
export function decideSsoSignIn(facts: PuniSsoFacts): PuniSsoSignInDecision {
  const { linkedPerson, provisionedPerson, isEmailDenied, addressOwner, addressOwnerProof } = facts;
  const outside = refuseOutsideDomains(facts);
  if (outside !== undefined) return outside;
  const person = linkedPerson ?? provisionedPerson;
  if (person !== undefined) return { outcome: 'link', person };
  if (isEmailDenied) {
    return refuse(
      'sso-email-not-verified',
      "the identity provider says the email address is not verified: the provider's administrator must mark it verified there",
    );
  }
  if (addressOwner === undefined) return { outcome: 'create' };
  if (addressOwnerProof === 'never-verified') return { outcome: 'take-over', person: addressOwner };
  return accountNotLinkedRefusal();
}

/**
 * Whether a return is of the round trip the intent went out with, in a browser still its person's:
 * an intent follows its person and not the browser, where somebody else may have signed in since.
 */
export function isIntentOfReturn(
  intent: Omit<PuniIntentFacts, 'isMember'>,
  { browserSession, isStartingBrowser, authnRequest }: PuniReturnFacts,
): boolean {
  const { person, session } = intent;
  if (intent.authnRequest !== authnRequest) return false;
  if (session !== undefined) return session.isLive && browserSession?.id === session.id;
  return isStartingBrowser && (browserSession === undefined || browserSession.person === person);
}

/** Also what a sign-in comes to whose intent another one spent first. */
export const endedIntent = refuse(
  'sso-link-intent-ended',
  'the link was used, has expired, or lost its session or membership: start it again',
);

/** What a sign-in comes to while SCIM changes the account it would be linked to. */
export const changedProvisioning = refuse(
  'sso-provisioning-changed',
  "the organization's directory changed the account at this moment: sign in again",
);

/** Whom a sign-in that carries a link intent is for, if it then spends the intent; a refusal spends none. */
export function decideSsoLink(
  facts: PuniSsoFacts,
  intent: PuniIntentFacts | undefined,
): Exclude<PuniSsoResolution, { readonly outcome: 'create' }> {
  const { linkedPerson, provisionedPerson, addressOwner } = facts;
  const outside = refuseOutsideDomains(facts);
  if (outside !== undefined) return outside;
  if (intent === undefined || !intent.isMember || !isIntentOfReturn(intent, facts)) {
    return endedIntent;
  }
  const { person } = intent;
  if ((linkedPerson ?? provisionedPerson ?? person) !== person) {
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
