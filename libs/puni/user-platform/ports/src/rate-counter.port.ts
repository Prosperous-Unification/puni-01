import type { PuniRateCount } from '@puni-monorepo/user-platform-domain';

/** Counters of requests, each by its key, shared by every process of one store. */
export interface PuniRateCounter {
  /** Adds one in a single write, which starts the count anew where its window had ended by `at`. */
  add(counted: {
    readonly key: string;
    readonly at: Date;
    readonly window: number;
  }): Promise<PuniRateCount>;
  /** Removes each counter whose window began before `before`. */
  removeBefore(before: Date): Promise<void>;
}
