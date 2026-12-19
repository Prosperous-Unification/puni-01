/**
 * The failure count at which the leaf runner that wrote the retained `leaves.json` journals stops a
 * leaf: an ordinary refusal adds one to an entry's count, a `failed` entry at this count is started
 * no more, and an owner stop stores this count whatever ran. The scheduler takes its tries from it;
 * a retained journal is read by this count whatever tries the scheduler gives.
 */
export const legacyLeafTries = 3;

/**
 * What a retained journal entry says of the refusals behind it: a count below
 * {@link legacyLeafTries} is that many refused attempts; a count at it may be the limit an owner
 * stop stored with no attempt behind it, so the number of refusals is unknown.
 */
type PuniLegacyRefusals =
  { readonly kind: 'known'; readonly count: number } | { readonly kind: 'indeterminate' };

/** What one retained journal entry establishes about its leaf. */
interface PuniLegacyLeafOutcome {
  readonly refusals: PuniLegacyRefusals;
  /** Held `failed` at {@link legacyLeafTries}, the runner's terminal condition; below it, retried. */
  readonly isStopped: boolean;
}

/** The fields of a retained journal entry its outcome reads: its state and its stored failure count. */
interface PuniLegacyLeafEntry {
  readonly state: string;
  readonly failures: number;
}

/**
 * The outcome a retained `leaves.json` entry records, read by the rule its runner wrote it under
 * whatever rule schedules retries now. A pending (`started`) or done entry and a `failed` one
 * below the tries are not stopped.
 */
export function legacyLeafOutcomeOf(entry: PuniLegacyLeafEntry): PuniLegacyLeafOutcome {
  const isAtTries = entry.failures >= legacyLeafTries;
  return {
    refusals: isAtTries ? { kind: 'indeterminate' } : { kind: 'known', count: entry.failures },
    isStopped: entry.state === 'failed' && isAtTries,
  };
}
