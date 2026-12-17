import type { closeCodes } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniPermission,
  PuniSubProfile,
  PuniTarget,
} from '@puni-monorepo/user-platform-domain';

export type PuniCloseName = keyof typeof closeCodes;

/** What the verifier library's `verifyRequest` reads of a request. */
export interface PuniSocketRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly dpopNonce?: string | undefined;
}

/** What the verifier library's `verifyRequest` answers, as far as the gateway reads it. */
type PuniSocketVerification =
  | {
      readonly principal: {
        readonly subProfile: PuniSubProfile;
        readonly person: string;
        readonly organization: string;
      };
    }
  | {
      readonly refusal: {
        readonly reason:
          | 'invalid-token'
          | 'wrong-audience'
          | 'dpop-required'
          | 'grant-inactive'
          | 'not-permitted'
          | 'auth-unavailable';
        readonly detail: string;
      };
    };

export type PuniSocketCheck = (
  request: PuniSocketRequest,
  permission: PuniPermission,
  target: PuniTarget,
) => Promise<PuniSocketVerification>;

type PuniVerifiedPrincipal = Extract<
  PuniSocketVerification,
  { readonly principal: unknown }
>['principal'];

export type PuniCheckOutcome =
  | { readonly kind: 'verified'; readonly principal: PuniVerifiedPrincipal }
  | { readonly kind: 'live' }
  | { readonly kind: 'refused'; readonly name: PuniCloseName; readonly reason: string };

/**
 * Every grant of a member holds it. A grant without it, as an agent's delegation, is still live
 * where the verifier refuses only `not-permitted`, which it judges after the token, its binding and
 * the grant.
 */
export const livenessPermission: PuniPermission = 'organization.read';

/** A self token's principal is a person; an agent acts for one, which is no presence of theirs. */
export const isPerson = (principal: PuniVerifiedPrincipal) => principal.subProfile === 'user';

/** How the socket fares by the verifier's answer, for a token that expires at `expiresAt`. */
export function outcomeOf(
  verification: PuniSocketVerification,
  { expiresAt, now }: { readonly expiresAt: Date; readonly now: Date },
): PuniCheckOutcome {
  if ('principal' in verification) return { kind: 'verified', principal: verification.principal };
  const { reason, detail } = verification.refusal;
  if (reason === 'not-permitted') return { kind: 'live' };
  if (reason === 'grant-inactive') {
    return { kind: 'refused', name: 'grant-revoked', reason: detail };
  }
  if (reason === 'auth-unavailable') {
    return { kind: 'refused', name: 'auth-unreachable', reason: detail };
  }
  const name = now >= expiresAt ? 'token-expired' : 'auth-refused';
  return { kind: 'refused', name, reason: detail };
}
