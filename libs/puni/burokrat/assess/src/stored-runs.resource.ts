import { posix } from 'node:path';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem, PuniRunStores } from '@puni-monorepo/shared-ports';
import type { PuniStoredRun, PuniStoredRunsResource } from './contract';
import { PuniRunStoreUnreadable } from './failures';

export interface PuniStoredRunsRequirements {
  readonly runStores: PuniRunStores;
  readonly fileSystem: PuniFileSystem;
}

/** The leaf journal a build run's `journal` input names, resolved from the workspace it ran in. */
function leafJournalOf(record: Readonly<Record<string, unknown>>): string | undefined {
  const { inputs, env } = record;
  const journal = isRecord(inputs) ? inputs['journal'] : undefined;
  const workspace = isRecord(env) ? env['workspace'] : undefined;
  const root = isRecord(workspace) ? workspace['root'] : undefined;
  return typeof journal === 'string' && typeof root === 'string'
    ? posix.resolve(root, journal, 'leaves.json')
    : undefined;
}

/** A store that is not there is refused before it is opened: opening would create one. */
export function createStoredRuns({
  runStores,
  fileSystem,
}: PuniStoredRunsRequirements): PuniStoredRunsResource {
  const unreadable = (path: string, reason: string, cause?: unknown) =>
    new PuniRunStoreUnreadable({ details: { path, reason }, cause });
  const readStore = async (path: string): Promise<readonly PuniStoredRun[]> => {
    const kind = fileSystem.stat(path, 'follow');
    if (kind !== 'file') {
      throw unreadable(path, kind === 'absent' ? 'nothing is there' : `it is a ${kind}`);
    }
    let store;
    try {
      store = await runStores.open({ kind: 'sqlite', path });
    } catch (cause) {
      throw unreadable(path, describeCause(cause), cause);
    }
    try {
      const runs: PuniStoredRun[] = [];
      for (const id of await store.records.list()) {
        const stored = (await store.records.read(id))?.record;
        const { runId, workflow, startedAt } = isRecord(stored) ? stored : {};
        if (
          !isRecord(stored) ||
          typeof runId !== 'string' ||
          typeof workflow !== 'string' ||
          typeof startedAt !== 'string'
        ) {
          throw unreadable(path, `its run ${id} names no run id, workflow and start`);
        }
        runs.push({
          run: runId,
          workflow,
          startedAt,
          store: path,
          leafJournal: leafJournalOf(stored),
        });
      }
      return runs;
    } finally {
      await store.close();
    }
  };
  return {
    async read(paths) {
      const runs: PuniStoredRun[] = [];
      for (const path of paths) runs.push(...(await readStore(path)));
      return runs;
    },
  };
}
