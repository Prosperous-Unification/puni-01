import type { PuniPublicJwk } from '@puni-monorepo/shared-auth-client';
import type {
  PuniEffectiveGrant,
  PuniGrant,
  PuniGrantId,
  PuniSubProfile,
} from '@puni-monorepo/user-platform-domain';

type PuniIntrospectedGrant = Pick<
  PuniGrant,
  'id' | 'kind' | 'state' | 'person' | 'organization' | 'version' | 'expiresAt'
> & {
  /** From the grant's parent to the root. */
  readonly chain: readonly PuniGrantId[];
};

export type PuniIntrospection =
  | { readonly active: false }
  | {
      readonly active: true;
      readonly sub: string;
      readonly subProfile: PuniSubProfile;
      readonly grant: PuniIntrospectedGrant;
      /** Absent for a self token, which no refresh token renews. */
      readonly family?: { readonly state: 'active' | 'revoked' } | undefined;
      readonly effective: PuniEffectiveGrant;
    };

export interface PuniIntrospectionClient {
  /** Rejects when auth gives no answer, so that no caller takes silence for either state. */
  introspect(token: string): Promise<PuniIntrospection>;
}

export interface PuniJwksSource {
  /** Reads the key set again before it answers that `keyId` is unknown, since auth rotates keys. */
  keyOf(keyId: string): Promise<PuniPublicJwk | undefined>;
}
