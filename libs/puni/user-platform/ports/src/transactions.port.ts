export interface PuniTransactionRunner<Transaction = unknown> {
  /**
   * Commits when `work` resolves and rolls back when it rejects; inside a running transaction it
   * nests as a savepoint. Repositories join the running transaction by themselves, so only an
   * adapter needs `transaction`.
   */
  run<T>(work: (transaction: Transaction) => Promise<T>): Promise<T>;
}

export interface PuniLockPort {
  /** Waits for `key`, then holds it until the running transaction ends; rejects outside one. */
  lock(key: string): Promise<void>;
}
