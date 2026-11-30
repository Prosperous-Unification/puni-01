import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { RunStoreLocation, RunStores } from '@puni-monorepo/shared-ports';
import { BunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';
import { RunStoreUnopened } from './failures';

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
 * The {@link RunStores} of this host: a SQLite file through {@link BunSqliteCheckpointer}, which
 * must be an absolute path, and a PostgreSQL database through LangGraph's own checkpointer, its
 * tables set up on opening. Either that cannot be opened is {@link RunStoreUnopened}.
 */
export function createRunStores(): RunStores {
  return {
    async open(location) {
      try {
        if (location.kind === 'sqlite') {
          if (!location.path.startsWith('/')) throw new Error('the path is not absolute');
          const checkpointer = new BunSqliteCheckpointer(location.path);
          return {
            checkpointer,
            close: () => {
              checkpointer.close();
              return Promise.resolve();
            },
          };
        }
        if (!/^postgres(?:ql)?:\/\//u.test(location.url)) {
          throw new Error('the URL is not postgres:// or postgresql://');
        }
        const checkpointer = PostgresSaver.fromConnString(location.url);
        await checkpointer.setup();
        return { checkpointer, close: () => checkpointer.end() };
      } catch (cause) {
        throw new RunStoreUnopened({
          details: { store: nameOf(location), reason: describeCause(cause) },
          cause,
        });
      }
    },
  };
}
