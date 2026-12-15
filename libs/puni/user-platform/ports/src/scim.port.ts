interface PuniScimCredential {
  readonly id: string;
  readonly state: 'active' | 'expired' | 'revoked' | 'decommissioned';
  readonly expiresAt: Date;
}

/** A directory's connection, whose people and groups are those of `organization`. */
export interface PuniScimConnection {
  readonly id: string;
  readonly organization: string;
  readonly state: 'active' | 'decommissioning' | 'decommissioned';
  readonly credentials: readonly PuniScimCredential[];
}

/** The only time a credential's token is known: the catalog keeps a keyed digest of it. */
export interface PuniIssuedScimCredential {
  readonly connection: string;
  readonly credential: string;
  readonly token: string;
  readonly expiresAt: Date;
}

interface PuniScimConnectionKey {
  readonly organization: string;
  readonly connection: string;
}

/**
 * SCIM's catalog of connections and their bearer credentials. Each call but `decommission` reads
 * and writes in the running transaction; `decommission` runs transactions of its own, so it is
 * called outside any.
 */
export interface PuniScimConnectionCatalog {
  create(asked: {
    readonly organization: string;
    readonly actor: string;
    readonly expiresAt: Date;
  }): Promise<PuniIssuedScimCredential>;
  ofOrganization(organization: string): Promise<readonly PuniScimConnection[]>;
  byKey(key: PuniScimConnectionKey): Promise<PuniScimConnection | undefined>;
  issue(
    asked: PuniScimConnectionKey & { readonly actor: string; readonly expiresAt: Date },
  ): Promise<PuniIssuedScimCredential>;
  revoke(
    asked: PuniScimConnectionKey & { readonly credential: string; readonly actor: string },
  ): Promise<void>;
  /** `reconciling` where its people are not all reconciled yet: a call again goes on with them. */
  decommission(
    asked: PuniScimConnectionKey & { readonly actor: string },
  ): Promise<'complete' | 'reconciling'>;
}
