import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

/**
 * An empty directory, removed when the running test ends: Bun runs a hook added inside a case when
 * that case ends, wherever this file was first loaded.
 */
export function createScratchDirectory(prefix: string): string {
  return removeScratchDirectoriesAfterEach().createDirectory(prefix);
}
