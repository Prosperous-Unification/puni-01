import { createNodeFileSystem, createRunStores } from '@puni-monorepo/shared-adapters';
import type { PuniFileSystem, PuniRunStores } from '@puni-monorepo/shared-ports';

export function createHostRunStores(): PuniRunStores {
  return createRunStores();
}

export function createHostFileSystem(): PuniFileSystem {
  return createNodeFileSystem();
}
