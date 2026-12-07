/**
 * Where a secret is kept, never its value: `provider` names the {@link PuniSecretProvider} that
 * resolves it (`env` for an environment variable, whose `path` is the variable's name), `path` the
 * secret within it, `field` one field of a secret that holds several, and `version` a version when
 * the provider keeps them.
 */
export interface PuniSecretRef {
  readonly provider: string;
  readonly path: string;
  readonly field?: string | undefined;
  readonly version?: number | undefined;
}

/** A provider's hold on a secret it issued for a while: its id, and when it ends as ISO 8601. */
export interface PuniSecretLease {
  readonly id: string;
  readonly expiresAt: string;
}

/** A secret's value, and the lease it was issued under when its provider issues them. */
export interface PuniResolvedSecret {
  readonly value: string;
  readonly lease?: PuniSecretLease | undefined;
}

/**
 * One source of secrets, named as a {@link PuniSecretRef}'s `provider` names it. Resolving is
 * asynchronous because a provider may be a service on the network. A provider that issues
 * leases revokes one in `release`; one that issues none has no `release`.
 */
export interface PuniSecretProvider {
  readonly name: string;
  resolve(ref: PuniSecretRef): Promise<PuniResolvedSecret>;
  release?(lease: PuniSecretLease): Promise<void>;
}
