import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

export type PuniOrRefusal<Answer> = Answer | { readonly refusal: PuniNamedErrorBody };

export interface PuniSignedIn {
  readonly person: string;
  readonly session: string;
  /** Of the request, which better-auth's own endpoints read the session from again. */
  readonly headers: Headers;
}

const statuses: Readonly<Record<string, number>> = {
  'session-required': 401,
  'self-grant-lapsed': 401,
  'session-lifetime-ended': 401,
  'recovery-ended': 401,
  'recovery-session-confined': 403,
  'self-token-unminted': 401,
  'agent-not-yours': 403,
  'email-not-verified': 403,
  'not-a-member': 403,
  'not-permitted': 403,
  'not-the-invitee': 403,
  'self-grant-required': 403,
  'join-request-not-allowed': 403,
  'sign-in-ended': 403,
  'sso-connection-limit': 403,
  'sso-session-confined': 403,
  'reauthentication-required': 403,
  'invalid-password': 403,
  'sso-sign-in-required': 403,
  'sso-required': 403,
  'dcr-refused': 403,
  'sso-session-required': 403,
  'recovery-link-unknown': 403,
  'sso-connection-not-active': 409,
  'owner-passkey-required': 409,
  'last-owner-passkey': 409,
  'enforcement-not-on': 409,
  'passkey-not-found': 404,
  'link-prompt-not-found': 404,
  'rollout-step-skipped': 409,
  'enforcement-not-served': 409,
  'rollout-not-available': 409,
  'grace-date-past': 409,
  'untrusted-origin': 403,
  'sso-connection-not-found': 404,
  'scim-connection-not-found': 404,
  'scim-connection-inactive': 409,
  'invitation-not-found': 404,
  'domain-not-claimed': 404,
  'join-request-not-found': 404,
  'member-not-found': 404,
  'delegation-not-found': 404,
  'device-request-not-found': 404,
  'device-request-decided': 409,
  'device-request-unscoped': 409,
  'organization-not-found': 404,
  'already-a-member': 409,
  'challenge-not-found': 409,
  'domain-held': 409,
  'domain-not-verified': 409,
  'join-request-decided': 409,
  'last-owner': 409,
  'last-method': 409,
  'sso-identity-required': 409,
  'method-not-found': 404,
  'last-sso-connection': 409,
  'sso-connection-elsewhere': 409,
};

/** Answers `refusal` with `status`, or the one its name has. */
export function refuse(refusal: PuniNamedErrorBody, status?: number): Response {
  return Response.json(refusal, { status: status ?? statuses[refusal.error] ?? 400 });
}

/** Nothing for a body that is no JSON, which is refused as a missing one. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (cause) {
    if (isSyntaxError(cause)) return undefined;
    throw cause;
  }
}

const readingMethods: ReadonlySet<string> = new Set(['GET', 'HEAD']);

async function isFromOwnOrigin(
  request: Request,
  isTrusted: (address: string) => Promise<boolean>,
): Promise<boolean> {
  const origin = request.headers.get('origin');
  if (origin !== null) return isTrusted(origin);
  return (
    readingMethods.has(request.method.toUpperCase()) &&
    request.headers.get('sec-fetch-site') === 'same-origin'
  );
}

/**
 * Who sent `request`, read by `readSession`, where it comes from one of auth's own origins.
 * better-auth checks the origin of the requests it is sent and not of auth's own calls, so each own
 * route checks it here: by a trusted Origin header, or, for a GET or HEAD that carries none (a
 * browser sends none on a same-origin read), by `Sec-Fetch-Site: same-origin`, which the browser
 * sets and a page's script cannot. Any other method needs a trusted Origin header.
 */
export async function readSignedIn<SignedIn>(
  request: Request,
  {
    isTrusted,
    readSession,
  }: {
    readonly isTrusted: (address: string) => Promise<boolean>;
    readonly readSession: (headers: Headers) => Promise<SignedIn | undefined>;
  },
): Promise<PuniOrRefusal<{ readonly signedIn: SignedIn }>> {
  if (!(await isFromOwnOrigin(request, isTrusted))) {
    const reason = "the request's origin is none of auth's own";
    return { refusal: { error: 'untrusted-origin', error_description: reason } };
  }
  const signedIn = await readSession(request.headers);
  if (signedIn !== undefined) return { signedIn };
  return { refusal: { error: 'session-required', error_description: 'sign in first' } };
}
