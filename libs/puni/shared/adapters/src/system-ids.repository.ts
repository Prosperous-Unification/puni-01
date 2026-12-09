import type { PuniIds } from '@puni-monorepo/shared-ports';

export function createSystemIds(): PuniIds {
  return { unique: () => crypto.randomUUID() };
}
