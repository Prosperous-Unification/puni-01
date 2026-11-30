import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { Pool } from 'pg';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { RunStoreLocation, RunStores } from '@puni-monorepo/shared-ports';
import { BunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';
import { RunStoreUnopened } from './failures';
import { BunSqliteRunRecords, PostgresRunRecords } from './run-records.repository';

/** `location` as a refusal may name it: a SQLite path whole, a PostgreSQL URL without its password. */
function nameOf(location: RunStoreLocation): string {
  if (location.kind === 'sqlite') return location.path;
  try {
    const url = new URL(location.url);
    url.password = '';
    url.username = '';
    return url.toString();
  } catch {
    return 'a PostgreSQL URL that is not a URL';
  }
}

/**
 * The {@link RunStores} of this host: a SQLite file through {@link BunSqliteCheckpointer} and
 * {@link BunSqliteRunRecords}, which must be an absolute path, and a PostgreSQL database through
 * LangGraph's own checkpointer and {@link PostgresRunRecords} over one pool, the checkpointer's
 * tables set up on opening. Either that cannot be opened is {@link RunStoreUnopened}.
 */
export function createRunStores(): RunStores {
  return {
    async open(location) {
      try {
        if (location.kind === 'sqlite') {
          if (!location.path.startsWith('/')) throw new Error('the path is not absolute');
          const checkpointer = new BunSqliteCheckpointer(location.path);
          const records = new BunSqliteRunRecords(location.path);
          return {
            checkpointer,
            records,
            close: () => {
              checkpointer.close();
              records.close();
              return Promise.resolve();
            },
          };
        }
        if (!/^postgres(?:ql)?:\/\//u.test(location.url)) {
          throw new Error('the URL is not postgres:// or postgresql://');
        }
        const pool = new Pool({ connectionString: location.url });
        const checkpointer = new PostgresSaver(pool);
        await checkpointer.setup();
        return {
          checkpointer,
          records: new PostgresRunRecords(pool),
          close: () => pool.end(),
        };
      } catch (cause) {
        throw new RunStoreUnopened({
          details: { store: nameOf(location), reason: describeCause(cause) },
          cause,
        });
      }
    },
  };
}
