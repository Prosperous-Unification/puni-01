export interface PuniSecretReference {
  readonly path: string;
  /** Where absent, the newest version. */
  readonly version?: number | undefined;
}

export interface PuniSecretLease {
  readonly id: string;
  /** The value is fetched again after this time, never used past it. */
  readonly expiresAt: Date;
}

export interface PuniStoredSecret {
  readonly version: number;
  readonly lease: PuniSecretLease;
}

/** Each call rejects naming the path, never the value. */
export interface PuniSecretStore {
  get(reference: PuniSecretReference): Promise<PuniStoredSecret & { readonly value: string }>;
  put(path: string, value: string): Promise<PuniStoredSecret>;
  renew(lease: PuniSecretLease): Promise<PuniSecretLease>;
  release(lease: PuniSecretLease): Promise<void>;
}
