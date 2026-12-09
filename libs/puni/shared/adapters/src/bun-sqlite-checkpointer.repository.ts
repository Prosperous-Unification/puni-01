import { Database, type Statement } from 'bun:sqlite';
import type { RunnableConfig } from '@langchain/core/runnables';
import {
  BaseCheckpointSaver,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  compareWritesSortKeys,
  copyCheckpoint,
  type PendingWrite,
  WRITES_IDX_MAP,
  writesSortKey,
} from '@langchain/langgraph-checkpoint';
import {
  PuniCheckpointUnreadable,
  PuniRunLeaseLost,
  PuniCheckpointRequestIncomplete,
} from './failures';

interface CheckpointRow {
  readonly thread_id: string;
  readonly checkpoint_ns: string;
  readonly checkpoint_id: string;
  readonly parent_checkpoint_id: string | null;
  readonly type: string | null;
  readonly checkpoint: Uint8Array;
  readonly metadata: Uint8Array;
  readonly pending_writes: string;
}

/** Bytes in hex: JSON holds no bytes, and text would change those that are not UTF-8. */
interface WriteColumn {
  readonly task_id: string;
  readonly channel: string;
  readonly type: string | null;
  readonly value: string | null;
  readonly task_path: string | null;
  readonly idx: number | null;
}

const selectCheckpoints = `
  SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata,
    (
      SELECT json_group_array(json_object(
        'task_id', pw.task_id, 'channel', pw.channel, 'type', pw.type,
        'value', CASE WHEN pw.value IS NULL THEN NULL ELSE hex(pw.value) END, 'task_path', pw.task_path, 'idx', pw.idx
      ))
      FROM writes AS pw
      WHERE pw.thread_id = checkpoints.thread_id
        AND pw.checkpoint_ns = checkpoints.checkpoint_ns
        AND pw.checkpoint_id = checkpoints.checkpoint_id
    ) AS pending_writes
  FROM checkpoints`;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCheckpoint(value: unknown): value is Checkpoint {
  return (
    isObject(value) &&
    typeof value['v'] === 'number' &&
    typeof value['id'] === 'string' &&
    isObject(value['channel_values']) &&
    isObject(value['channel_versions'])
  );
}

function isMetadata(value: unknown): value is CheckpointMetadata {
  return (
    isObject(value) &&
    typeof value['source'] === 'string' &&
    typeof value['step'] === 'number' &&
    isObject(value['parents'])
  );
}

/** Sorted here, not in SQL, so the order never depends on a collation. */
function sortedWrites(json: string): WriteColumn[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed))
    throw new PuniCheckpointUnreadable({
      details: { reason: 'the pending writes of a checkpoint are not a list' },
    });
  const columns = parsed.map((entry: unknown): WriteColumn => {
    if (
      !isObject(entry) ||
      typeof entry['task_id'] !== 'string' ||
      typeof entry['channel'] !== 'string'
    ) {
      throw new PuniCheckpointUnreadable({
        details: { reason: 'a pending write of a checkpoint names no task or channel' },
      });
    }
    const text = (key: string) => (typeof entry[key] === 'string' ? entry[key] : null);
    return {
      task_id: entry['task_id'],
      channel: entry['channel'],
      type: text('type'),
      value: text('value'),
      task_path: text('task_path'),
      idx: typeof entry['idx'] === 'number' ? entry['idx'] : null,
    };
  });
  return columns
    .map((column) => ({
      key: writesSortKey(column.task_path ?? '', column.task_id, column.idx ?? 0),
      column,
    }))
    .sort((left, right) => compareWritesSortKeys(left.key, right.key))
    .map(({ column }) => column);
}

/**
 * A port of `@langchain/langgraph-checkpoint-sqlite` 1.1.1 (MIT, LangChain) to `bun:sqlite`,
 * as Bun refuses `better-sqlite3`; without its upgrades of older databases.
 */
export class PuniBunSqliteCheckpointer extends BaseCheckpointSaver {
  readonly #db: Database;
  readonly #holder: string | undefined;
  readonly #latest: Statement<CheckpointRow, [string, string]>;
  readonly #exact: Statement<CheckpointRow, [string, string, string]>;
  readonly #put: Statement<
    unknown,
    [string, string, string, string | null, string, Uint8Array, Uint8Array]
  >;

  constructor(path: string | Database, holder?: string) {
    super();
    this.#holder = holder;
    if (typeof path !== 'string') {
      this.#db = path;
    } else {
      this.#db = new Database(path, { create: true, strict: true });
      this.#db.run('PRAGMA journal_mode = WAL');
      this.#db.run('PRAGMA busy_timeout = 5000');
    }
    this.#db.run(`CREATE TABLE IF NOT EXISTS checkpoints (
      thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL,
      parent_checkpoint_id TEXT, type TEXT, checkpoint BLOB, metadata BLOB,
      PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id))`);
    this.#db.run(`CREATE TABLE IF NOT EXISTS writes (
      thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL,
      task_id TEXT NOT NULL, task_path TEXT NOT NULL DEFAULT '', idx INTEGER NOT NULL,
      channel TEXT NOT NULL, type TEXT, value BLOB,
      PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx))`);
    this.#latest = this.#db.query(
      `${selectCheckpoints} WHERE thread_id = ? AND checkpoint_ns = ? ORDER BY checkpoint_id DESC LIMIT 1`,
    );
    this.#exact = this.#db.query(
      `${selectCheckpoints} WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
    );
    this.#put = this.#db.query(
      `INSERT OR REPLACE INTO checkpoints
        (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  /** Writes are refused unless `holder` holds the run's lease, checked in the write's transaction. */
  fencedBy(holder: string): PuniBunSqliteCheckpointer {
    return new PuniBunSqliteCheckpointer(this.#db, holder);
  }

  #fenced(threadId: string, write: () => void): void {
    this.#db
      .transaction(() => {
        if (this.#holder !== undefined) {
          const row = this.#db
            .query<{ lease_holder: string | null }, [string]>(
              'SELECT lease_holder FROM puni_runs WHERE run_id = ?',
            )
            .get(threadId);
          if (row?.lease_holder !== this.#holder) {
            throw new PuniRunLeaseLost({ details: { holder: this.#holder, runId: threadId } });
          }
        }
        write();
      })
      .immediate();
  }

  async #tupleOf(row: CheckpointRow, config: RunnableConfig): Promise<CheckpointTuple> {
    const pendingWrites = await Promise.all(
      sortedWrites(row.pending_writes).map(async (write): Promise<[string, string, unknown]> => [
        write.task_id,
        write.channel,
        await this.serde.loadsTyped(
          write.type ?? 'json',
          write.value === null ? '' : Buffer.from(write.value, 'hex'),
        ),
      ]),
    );
    const checkpoint: unknown = await this.serde.loadsTyped(row.type ?? 'json', row.checkpoint);
    if (!isCheckpoint(checkpoint)) {
      throw new PuniCheckpointUnreadable({
        details: {
          reason: `the checkpoint ${row.checkpoint_id} of thread ${row.thread_id} is not a checkpoint`,
        },
      });
    }
    if (checkpoint.v < 4) {
      throw new PuniCheckpointUnreadable({
        details: {
          reason: `the checkpoint ${row.checkpoint_id} of thread ${row.thread_id} is version ${String(checkpoint.v)}, older than 4, which this checkpointer does not read`,
        },
      });
    }
    const metadata: unknown = await this.serde.loadsTyped(row.type ?? 'json', row.metadata);
    if (!isMetadata(metadata)) {
      throw new PuniCheckpointUnreadable({
        details: {
          reason: `the metadata of checkpoint ${row.checkpoint_id} is not checkpoint metadata`,
        },
      });
    }
    return {
      config,
      checkpoint,
      metadata,
      ...(row.parent_checkpoint_id === null
        ? {}
        : {
            parentConfig: {
              configurable: {
                thread_id: row.thread_id,
                checkpoint_ns: row.checkpoint_ns,
                checkpoint_id: row.parent_checkpoint_id,
              },
            },
          }),
      pendingWrites,
    };
  }

  override async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const {
      thread_id: threadId,
      checkpoint_ns: namespace = '',
      checkpoint_id: checkpointId,
    } = (config.configurable ?? {}) as {
      thread_id?: string;
      checkpoint_ns?: string;
      checkpoint_id?: string;
    };
    if (threadId === undefined)
      throw new PuniCheckpointRequestIncomplete({
        details: { reason: 'a checkpoint read needs configurable.thread_id' },
      });
    const row =
      checkpointId === undefined
        ? this.#latest.get(threadId, namespace)
        : this.#exact.get(threadId, namespace, checkpointId);
    if (row === null) return undefined;
    return this.#tupleOf(row, {
      configurable: {
        thread_id: row.thread_id,
        checkpoint_ns: namespace,
        checkpoint_id: row.checkpoint_id,
      },
    });
  }

  override async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const configurable = (config.configurable ?? {}) as {
      thread_id?: string;
      checkpoint_ns?: string | null;
    };
    const before = (options?.before?.configurable ?? {}) as { checkpoint_id?: string };
    const filter = Object.entries(options?.filter ?? {}).filter(([, value]) => value !== undefined);
    const where: string[] = [];
    const args: string[] = [];
    if (configurable.thread_id !== undefined) {
      where.push('thread_id = ?');
      args.push(configurable.thread_id);
    }
    if (configurable.checkpoint_ns !== undefined && configurable.checkpoint_ns !== null) {
      where.push('checkpoint_ns = ?');
      args.push(configurable.checkpoint_ns);
    }
    if (before.checkpoint_id !== undefined) {
      where.push('checkpoint_id < ?');
      args.push(before.checkpoint_id);
    }
    for (const [key, value] of filter) {
      where.push('jsonb(CAST(metadata AS TEXT))->? = ?');
      args.push(`$.${key}`, JSON.stringify(value));
    }
    const limit = options?.limit === undefined ? '' : ` LIMIT ${String(Math.trunc(options.limit))}`;
    const sql = `${selectCheckpoints}${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY checkpoint_id DESC${limit}`;
    for (const row of this.#db.query<CheckpointRow, string[]>(sql).all(...args)) {
      yield await this.#tupleOf(row, {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      });
    }
  }

  override async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    const configurable = (config.configurable ?? {}) as {
      thread_id?: string;
      checkpoint_ns?: string;
      checkpoint_id?: string;
    };
    if (configurable.thread_id === undefined) {
      throw new PuniCheckpointRequestIncomplete({
        details: { reason: 'a checkpoint write needs configurable.thread_id' },
      });
    }
    const namespace = configurable.checkpoint_ns ?? '';
    const [[checkpointType, checkpointBytes], [metadataType, metadataBytes]] = await Promise.all([
      this.serde.dumpsTyped(copyCheckpoint(checkpoint)),
      this.serde.dumpsTyped(metadata),
    ]);
    if (checkpointType !== metadataType) {
      throw new PuniCheckpointUnreadable({
        details: { reason: 'the checkpoint and its metadata serialized to different types' },
      });
    }
    const threadId = configurable.thread_id;
    this.#fenced(threadId, () =>
      this.#put.run(
        threadId,
        namespace,
        checkpoint.id,
        configurable.checkpoint_id ?? null,
        checkpointType,
        checkpointBytes,
        metadataBytes,
      ),
    );
    return {
      configurable: {
        thread_id: configurable.thread_id,
        checkpoint_ns: namespace,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  override async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string,
  ): Promise<void> {
    const configurable = (config.configurable ?? {}) as {
      thread_id?: string;
      checkpoint_ns?: string;
      checkpoint_id?: string;
    };
    if (configurable.thread_id === undefined || configurable.checkpoint_id === undefined) {
      throw new PuniCheckpointRequestIncomplete({
        details: { reason: 'pending writes need configurable.thread_id and checkpoint_id' },
      });
    }
    const { thread_id: threadId, checkpoint_id: checkpointId } = configurable;
    const conflict = writes.every(([channel]) => channel in WRITES_IDX_MAP)
      ? 'OR REPLACE'
      : 'OR IGNORE';
    const rows = await Promise.all(
      writes.map(async ([channel, value], index) => {
        const [type, bytes] = await this.serde.dumpsTyped(value);
        return [
          threadId,
          configurable.checkpoint_ns ?? '',
          checkpointId,
          taskId,
          taskPath ?? '',
          WRITES_IDX_MAP[channel] ?? index,
          channel,
          type,
          bytes,
        ] as const;
      }),
    );
    const insert = this.#db.query(
      `INSERT ${conflict} INTO writes
        (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#fenced(threadId, () => {
      for (const row of rows) insert.run(...row);
    });
  }

  override deleteThread(threadId: string): Promise<void> {
    this.#db.transaction(() => {
      this.#db.run('DELETE FROM checkpoints WHERE thread_id = ?', [threadId]);
      this.#db.run('DELETE FROM writes WHERE thread_id = ?', [threadId]);
    })();
    return Promise.resolve();
  }

  close(): void {
    this.#db.close();
  }
}
