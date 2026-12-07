export interface PuniSecretRef {
  readonly provider: string;
  /** For provider `env`, the variable's name. */
  readonly path: string;
  readonly field?: string | undefined;
  readonly version?: number | undefined;
}

export interface PuniSecretLease {
  readonly id: string;
  readonly expiresAt: string;
}

export interface PuniResolvedSecret {
  readonly value: string;
  readonly lease?: PuniSecretLease | undefined;
}

export interface PuniSecretProvider {
  readonly name: string;
  resolve(ref: PuniSecretRef): Promise<PuniResolvedSecret>;
  release?(lease: PuniSecretLease): Promise<void>;
}
