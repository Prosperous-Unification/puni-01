export interface PuniIds {
  /** A new id that no other call answers, as the store's ids are. */
  unique(): string;
}
