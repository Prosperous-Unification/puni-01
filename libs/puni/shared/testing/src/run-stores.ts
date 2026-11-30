import { createRunStores } from '@puni-monorepo/shared-adapters';
import type { RunStores } from '@puni-monorepo/shared-ports';

/**
 * The run stores of this host, as the app opens them: a test of a workflow on LangGraph keeps its
 * runs in a real SQLite file in a temporary directory it removes.
 */
export function hostRunStores(): RunStores {
  return createRunStores();
}
