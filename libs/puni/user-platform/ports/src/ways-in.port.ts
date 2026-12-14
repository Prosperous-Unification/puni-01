/** What lets a person in, but for the grants, by id. */
interface PuniWaysIn {
  /** A password is the one of the provider `credential`. */
  readonly accounts: readonly { readonly id: string; readonly provider: string }[];
  readonly passkeys: readonly string[];
  readonly sessions: readonly string[];
  readonly linkIntents: readonly string[];
}

export interface PuniWaysInRepository {
  ofPerson(person: string): Promise<PuniWaysIn>;
  remove(kind: 'accounts' | 'passkeys' | 'sessions', ids: readonly string[]): Promise<void>;
  removeLinkIntentsOf(person: string): Promise<void>;
}
