export interface PuniSecretSettings {
  /** Where the SecretStore has the key that encrypts columns. */
  readonly columnKeyPath: string;
  readonly leaseSeconds: number;
  /** Holds version 2 of the secret `auth/column-key` as `PUNI_SECRET_AUTH__COLUMN_KEY__V2`. */
  readonly environment: Readonly<Record<string, string | undefined>>;
}
