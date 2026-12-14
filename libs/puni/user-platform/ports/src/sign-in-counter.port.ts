export interface PuniSignInsEnd {
  readonly person: string;
  /** The counter's new number. */
  readonly signInNumber: number;
  /** Whose row the write matches at all. */
  readonly among: 'everyone' | 'never-verified';
  /** Whether the person's address counts as proven from then on. */
  readonly marksVerified: boolean;
}

/**
 * Tells which sign-ins began before a person's were last ended. It is a number in the database and
 * no time, since clocks differ and a time is taken before the commit that others see.
 */
export interface PuniSignInCounter {
  read(): Promise<number>;
  /** Returns the new number and holds the counter until the running transaction ends; rejects outside one. */
  raise(): Promise<number>;
  /** The number the person's sign-ins were last ended with, or nothing where there is no such person. */
  endedOf(person: string): Promise<number | undefined>;
  /** Writes the number on the person's row, in one write that matches or changes nothing. */
  recordEnd(end: PuniSignInsEnd): Promise<'recorded' | 'unmatched'>;
}
