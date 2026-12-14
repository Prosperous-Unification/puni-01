import type { SQL } from 'drizzle-orm';
import { settled } from '@puni-monorepo/shared-failures';
import type { PuniTransactionRunner } from '@puni-monorepo/user-platform-ports';
import {
  PuniNestedTransactionOpen,
  PuniReadRefused,
  PuniTransactionEnded,
  PuniWriteRefused,
} from './failures';
import { createSerialQueue } from './serial-queue';
import { isPlainSelect } from './statement-text';

/** What the store of either dialect offers the repositories written over it. */
export interface PuniStoreTransactions<
  Dialect extends 'sqlite' | 'postgres',
  Database,
> extends PuniTransactionRunner<Database> {
  readonly dialect: Dialect;
  readonly run: <T>(work: (transaction: Database) => Promise<T>) => Promise<T>;
  /** For use outside a transaction; its `transaction()` is `run`. */
  readonly database: Database;
  runningTransaction(): PuniRunningTransaction<Database> | undefined;
  close(): Promise<void>;
}

/** The calls of `AsyncLocalStorage` that tell which transaction a call is made in. */
export interface PuniTransactionContext<Database> {
  getStore(): PuniRunningTransaction<Database> | undefined;
  run<T>(transaction: PuniRunningTransaction<Database>, work: () => T): T;
}

interface TransactionConnection<Database> {
  readonly dialect: 'sqlite' | 'postgres';
  readonly context: PuniTransactionContext<Database>;
  /** Passes each statement to `assertMaySend` as it sends it. */
  readonly database: Database;
  execute(statement: SQL): Promise<unknown>;
  /** Sends a statement that opens or ends a savepoint, before it returns and unasserted. */
  send(text: string): Promise<unknown>;
}

/** A transaction or, at a depth above 0, a savepoint on the connection of one. */
export class PuniRunningTransaction<Database> {
  readonly #connection: TransactionConnection<Database>;
  readonly #parent: PuniRunningTransaction<Database> | undefined;
  readonly #depth: number;
  /** Shared by all of one connection: the transaction whose work alone may write there now. */
  readonly #mark: { innermost: PuniRunningTransaction<Database> };
  // Savepoints of one connection form a stack, so two opened side by side would end each other.
  readonly #nested = createSerialQueue();
  #isRunning = true;
  #hasEnded = false;

  constructor(
    connection: TransactionConnection<Database>,
    parent?: PuniRunningTransaction<Database>,
  ) {
    this.#connection = connection;
    this.#parent = parent;
    this.#depth = parent === undefined ? 0 : parent.#depth + 1;
    this.#mark = parent === undefined ? { innermost: this } : parent.#mark;
  }

  /**
   * The transaction the call is made in, or undefined where every one around it has ended. Work
   * left over from a nested one is refused: in the one around it, it would outlive a rollback.
   */
  static current<Database>(
    context: PuniTransactionContext<Database>,
  ): PuniRunningTransaction<Database> | undefined {
    const transaction = context.getStore();
    if (transaction === undefined || transaction.#isRunning) return transaction;
    let around = transaction.#parent;
    while (around !== undefined && !around.#isRunning) around = around.#parent;
    if (around !== undefined) throw transaction.#describeEnd();
    return undefined;
  }

  /**
   * Refuses `text`, sent through the store's own database, where the call is made in a transaction
   * of `context`: there a read misses what the transaction wrote, and a write commits by itself or
   * waits for that very transaction.
   */
  static assertOutside(context: PuniTransactionContext<unknown>, text: string): void {
    if (PuniRunningTransaction.current(context) === undefined) return;
    if (isPlainSelect(text)) throw new PuniReadRefused({ details: {} });
    throw new PuniWriteRefused({ details: { through: 'database' } });
  }

  /** False too once a transaction around this one has ended, and this one with it. */
  #isOpen(): boolean {
    return !this.#hasEnded && (this.#parent === undefined || this.#parent.#isOpen());
  }

  /**
   * Goes by the async context of the call, since all work on a connection shares one database
   * object: a write from around an open savepoint would be lost if that rolled back, and waiting
   * for the savepoint could wait for work that awaits the write.
   */
  assertMaySend(text: string): void {
    if (!this.#isOpen()) throw this.#describeEnd();
    if (isPlainSelect(text)) return;
    if (PuniRunningTransaction.current(this.#connection.context) === this.#mark.innermost) return;
    throw new PuniWriteRefused({ details: { through: 'transaction' } });
  }

  async execute(statement: SQL): Promise<void> {
    await this.#connection.execute(statement);
  }

  async perform<T>(work: (database: Database) => Promise<T>): Promise<T> {
    const { context, database } = this.#connection;
    try {
      // A query of Drizzle is sent when it is awaited, so work that returns one is awaited in here.
      const value = await context.run(this, async () => await work(database));
      if (this.#isOpen() && this.#mark.innermost !== this)
        throw new PuniNestedTransactionOpen({ details: {} });
      return value;
    } finally {
      this.#isRunning = false;
      this.#hasEnded = this.#parent === undefined;
    }
  }

  nest<T>(work: (database: Database) => Promise<T>): Promise<T> {
    return this.#nested.hold(async () => {
      if (!this.#isRunning || !this.#isOpen()) throw this.#describeEnd();
      const nested = new PuniRunningTransaction(this.#connection, this);
      const savepoint = `nested_${String(nested.#depth)}`;
      this.#mark.innermost = nested;
      try {
        await this.#connection.send(`savepoint ${savepoint}`);
      } catch (failure) {
        // A rollback would reach an earlier savepoint of this name, and undo what came after it.
        if (this.#isOpen()) this.#mark.innermost = this;
        throw failure;
      }
      try {
        const value = await nested.perform(work);
        await this.#endNested(nested, `release savepoint ${savepoint}`);
        return value;
      } catch (failure) {
        // Where this fails the whole transaction is lost, and its next statement or commit says so.
        await settled(this.#endNested(nested, `rollback to savepoint ${savepoint}`));
        throw failure;
      }
    });
  }

  async #endNested(nested: PuniRunningTransaction<Database>, statement: string): Promise<void> {
    if (!this.#isOpen()) throw this.#describeEnd();
    nested.#hasEnded = true;
    this.#mark.innermost = this;
    await this.#connection.send(statement);
  }

  #describeEnd() {
    return new PuniTransactionEnded({ details: { dialect: this.#connection.dialect } });
  }
}
