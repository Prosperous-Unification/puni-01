import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { Pool } from 'pg';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniRunStoreLocation, PuniRunStores } from '@puni-monorepo/shared-ports';
import { PuniBunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';
import { PuniRunStoreUnopened } from './failures';
import { PuniBunSqliteRoundJournal, PuniPostgresRoundJournal } from './round-journal.repository';
import { PuniBunSqliteRunRecords, PuniPostgresRunRecords } from './run-records.repository';

/** `location` as a refusal may name it: a SQLite path whole, a PostgreSQL URL without its password. */
function nameOf(location: PuniRunStoreLocation): string {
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
 * The {@link PuniRunStores} of this host: a SQLite file through {@link PuniBunSqliteCheckpointer},
 * {@link PuniBunSqliteRunRecords} and {@link PuniBunSqliteRoundJournal}, which must be an absolute path,
 * and a PostgreSQL database through LangGraph's own checkpointer, {@link PuniPostgresRunRecords} and
 * {@link PuniPostgresRoundJournal} over one pool, the checkpointer's
 * tables set up on opening. Either that cannot be opened is {@link PuniRunStoreUnopened}.
 */
export function createRunStores(): PuniRunStores {
  return {
    async open(location) {
      try {
        if (location.kind === 'sqlite') {
          if (!location.path.startsWith('/')) throw new Error('the path is not absolute');
          const checkpointer = new PuniBunSqliteCheckpointer(location.path);
          const records = new PuniBunSqliteRunRecords(location.path);
          const journal = new PuniBunSqliteRoundJournal(location.path);
          return {
            checkpointer,
            checkpointerFor: (holder) => checkpointer.fencedBy(holder),
            records,
            journal,
            close: () => {
              checkpointer.close();
              records.close();
              journal.close();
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
          checkpointerFor: () => checkpointer,
          records: new PuniPostgresRunRecords(pool),
          journal: new PuniPostgresRoundJournal(pool),
          close: () => pool.end(),
        };
      } catch (cause) {
        throw new PuniRunStoreUnopened({
          details: { store: nameOf(location), reason: describeCause(cause) },
          cause,
        });
      }
    },
  };
}
