import { createNodeFileSystem, createRunStores } from '@puni-monorepo/shared-adapters';
import type { PuniFileSystem, PuniRunStores } from '@puni-monorepo/shared-ports';

export function hostRunStores(): PuniRunStores {
  return createRunStores();
}

export function hostFileSystem(): PuniFileSystem {
  return createNodeFileSystem();
}
