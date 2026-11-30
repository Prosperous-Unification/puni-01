import { createNodeFileSystem, createRunStores } from '@puni-monorepo/shared-adapters';
import type { FileSystem, RunStores } from '@puni-monorepo/shared-ports';

/**
 * The run stores of this host, as the app opens them: a test of a workflow on LangGraph keeps its
 * runs in a real SQLite file in a temporary directory it removes.
 */
export function hostRunStores(): RunStores {
  return createRunStores();
}

/** This host's file system, for a test whose runs live in real files that a memory host cannot see. */
export function hostFileSystem(): FileSystem {
  return createNodeFileSystem();
}
